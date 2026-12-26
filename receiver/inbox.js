'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const DIR = /^\d{8}-\d{6}-\d{3}_[a-f0-9-]{36}$/;
const REQUEST_BYTES = 32 * 1024 * 1024;
const pageName = n => String(n + 1).padStart(2, '0') + '.jpg';

class Rejection extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function batches(root) {
  const inbox = path.join(root, 'inbox');
  if (!fs.existsSync(inbox)) return [];
  return fs.readdirSync(inbox, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && DIR.test(entry.name) && UUID.test(entry.name.slice(20)))
    .map(entry => entry.name).sort().reverse();
}

function latest(root = ROOT) {
  const [name] = batches(root);
  if (!name) return null;
  const dir = path.join(root, 'inbox', name);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'batch.json'), 'utf8'));
  if (!Array.isArray(manifest.pages) || !manifest.pages.length) {
    throw new Error('批次清单不完整。');
  }
  const files = manifest.pages.map((page, i) => {
    const file = path.join(dir, pageName(i));
    if (page !== pageName(i) || !fs.lstatSync(file).isFile()) throw new Error('批次图片缺失。');
    return file;
  });
  return { batch: name, receivedAt: manifest.receivedAt, kind: manifest.kind, note: manifest.note, files };
}

// Check the JPEG envelope and frame size before accepting a camera page.
function isPhoto(data) {
  if (data.length < 32 || data.readUInt16BE(0) !== 0xffd8 ||
      data.readUInt16BE(data.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let p = 2; p + 4 < data.length && data[p] === 0xff;) {
    const marker = data[p + 1];
    const size = data.readUInt16BE(p + 2);
    if (size < 2 || p + 2 + size > data.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (size < 11) return false;
      const h = data.readUInt16BE(p + 5), w = data.readUInt16BE(p + 7);
      frame = w > 0 && h > 0 && w <= 3200 && h <= 3200;
    }
    if (marker === 0xda) return frame && size >= 8 && p + size + 4 < data.length;
    p += size + 2;
  }
  return false;
}

async function parsePart(req) {
  const type = req.headers['content-type'] || '';
  if (!/^multipart\/form-data;\s*boundary=[\w-]{1,80}$/i.test(type)) throw new Rejection(415, 'multipart');
  const length = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(length) || length < 1) throw new Rejection(411, 'length');
  if (length > REQUEST_BYTES + 16384) throw new Rejection(413, 'size');

  let form;
  try {
    form = await new Response(req, { headers: { 'content-type': type } }).formData();
  } catch {
    throw new Rejection(400, 'multipart');
  }
  const id = form.get('id'), kind = form.get('kind'), note = form.get('note');
  const files = form.getAll('page');
  if (typeof id !== 'string' || !UUID.test(id) || !['problem', 'book'].includes(kind) ||
      typeof note !== 'string' || note.length > 300 || files.length < 1) {
    throw new Rejection(400, 'fields');
  }
  const pages = [];
  let total = 0;
  for (const file of files) {
    if (!(file instanceof File) || file.type !== 'image/jpeg') throw new Rejection(415, 'type');
    total += file.size;
    if (file.size > 6 * 1024 * 1024 || total > REQUEST_BYTES) throw new Rejection(413, 'size');
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!isPhoto(bytes)) throw new Rejection(422, 'jpeg');
    pages.push(bytes);
  }
  const parts = req.url === '/v1/batches/parts';
  const offset = parts ? Number(req.headers['x-math3-offset']) : 0;
  const count = parts ? Number(req.headers['x-math3-total']) : pages.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(count) ||
      offset + pages.length > count) throw new Rejection(400, 'range');
  return { id, kind, note, pages, offset, count };
}

// Only one unfinished draft per paired phone. An interrupted retry starts from page zero.
function createInbox(root) {
  const pending = new Map();
  function discard(key) {
    const part = pending.get(key);
    if (!part) return;
    pending.delete(key);
    clearTimeout(part.timer);
    if (part.tmp) fs.rmSync(part.tmp, { recursive: true, force: true });
  }

  async function receive(req, key) {
    const { id, kind, note, pages, offset, count } = await parsePart(req);
    if (offset === 0) {
      discard(key);
      const staging = path.join(root, '.tmp', 'receiver');
      fs.mkdirSync(staging, { recursive: true });
      const tmp = fs.mkdtempSync(path.join(staging, 'upload-'));
      const hash = createHash('sha256').update(JSON.stringify([kind, note]));
      pending.set(key, { id, kind, note, count, tmp, hash, names: [] });
    }
    const batch = pending.get(key);
    if (!batch || batch.id !== id || batch.kind !== kind || batch.note !== note ||
        batch.count !== count || batch.names.length !== offset) throw new Rejection(409, 'sequence');
    clearTimeout(batch.timer);
    batch.timer = null;
    try {
      for (const bytes of pages) {
        const name = pageName(batch.names.length);
        fs.writeFileSync(path.join(batch.tmp, name), bytes);
        batch.hash.update(String(bytes.length)).update(':').update(bytes);
        batch.names.push(name);
      }
      if (batch.names.length < count) {
        batch.timer = setTimeout(() => {
          try { discard(key); }
          catch (error) { console.error('清理未完成的临时批次失败', error.message); }
        }, 5 * 60 * 1000).unref();
        return { next: batch.names.length };
      }
      const name = publish(root, batch);
      return { name, kind, count };
    } finally {
      if (!batch.timer) discard(key);
    }
  }

  function close() {
    for (const key of pending.keys()) discard(key);
  }
  return { receive, close };
}

// Synchronous publication keeps concurrent retries from racing between lookup and rename.
function publish(root, batch) {
  const { id, kind, note, tmp, hash, names } = batch;
  const digest = hash.digest('hex');
  const inbox = path.join(root, 'inbox');
  const existing = batches(root).find(name => name.endsWith('_' + id));
  if (existing) {
    const saved = JSON.parse(fs.readFileSync(path.join(inbox, existing, 'batch.json'), 'utf8'));
    if (saved.digest !== digest) throw new Rejection(409, 'conflict');
    return existing;
  }
  const receivedAt = new Date().toISOString();
  const local = new Date(Date.parse(receivedAt) + 8 * 3600000).toISOString();
  const name = local.slice(0, 10).replaceAll('-', '') + '-' + local.slice(11, 19).replaceAll(':', '') +
    '-' + local.slice(20, 23) + '_' + id;
  fs.mkdirSync(inbox, { recursive: true });
  const manifest = { id, receivedAt, kind, note, pages: names, digest };
  fs.writeFileSync(path.join(tmp, 'batch.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.renameSync(tmp, path.join(inbox, name));
  batch.tmp = null;
  return name;
}

module.exports = { ROOT, Rejection, createInbox, latest };
