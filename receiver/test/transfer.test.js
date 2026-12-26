'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const dgram = require('node:dgram');
const { once } = require('node:events');
const { ROOT, latest } = require('../inbox');
const { identity, receiver, network, DISCOVERY } = require('../server');

test('Windows 接收端和安卓 Java 客户端', async t => {
  const net = network();
  const tls = identity();
  const home = path.join(ROOT, '.tmp', 'test');
  fs.mkdirSync(home, { recursive: true });
  const root = fs.mkdtempSync(path.join(home, 'transfer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = receiver({ ...net, root, tls, log() {} });
  const port = await app.start(0);
  t.after(() => { if (app.server.listening) app.stop(); });

  await t.test('发现响应只包含地址和公开指纹', async () => {
    const udp = dgram.createSocket('udp4');
    try {
      const reply = once(udp, 'message', { signal: AbortSignal.timeout(3000) });
      udp.send(DISCOVERY, port, net.address);
      assert.equal((await reply)[0].toString(), 'MATH3_1 ' + net.address + ' ' + tls.fingerprint);
    } finally {
      udp.close();
    }
  });

  const request = (route, headers = {}, body = '') => new Promise((resolve, reject) => {
    const r = https.request({ host: net.address, port, method: 'POST', path: '/v1/' + route,
      headers, rejectUnauthorized: false, agent: false }, res => {
      let result = '';
      res.on('data', d => result += d);
      res.on('end', () => resolve({ status: res.statusCode, result }));
    });
    r.on('error', reject);
    r.end(body);
  });
  await t.test('未配对拒收，错误格式、过大请求与伪图片均不入库', async () => {
    assert.equal((await request('batches')).status, 401);
    const pair = await request('pair', { 'X-Math3-Code': app.code });
    assert.equal(pair.status, 200);
    const headers = { Authorization: 'Bearer ' + pair.result };
    assert.equal((await request('batches', headers, 'x')).status, 415);
    headers['Content-Type'] = 'multipart/form-data; boundary=test';
    assert.equal((await request('batches', { ...headers, 'Content-Length': 40 * 1024 * 1024 })).status, 413);
    const data = new FormData();
    data.set('id', crypto.randomUUID());
    data.set('note', '');
    data.set('kind', 'problem');
    data.set('page', new Blob(['bad image'], { type: 'image/jpeg' }), '../escape.jpg');
    const response = new Response(data);
    headers['Content-Type'] = response.headers.get('content-type');
    assert.equal((await request('batches', headers, Buffer.from(await response.arrayBuffer()))).status, 422);
    assert.equal(latest(root), null);
  });

  await t.test('真 TLS 指纹、配对码、防重放、两页顺序、重试及冲突保护', async () => {
    const bin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : '';
    const client = path.join(ROOT, 'android/app/src/main/java/study/math3/Link.java');
    const fixture = path.join(__dirname, 'Transfer.java');
    await execFile(path.join(bin, 'javac'), ['-encoding', 'UTF-8', '-d', root, client, fixture]);
    await execFile(path.join(bin, 'java'), ['-Djava.awt.headless=true', '-cp', root, 'study.math3.Transfer',
      net.address, String(port), tls.fingerprint, app.code, root], { timeout: 25000 });
    const saved = latest(root);
    assert.equal(saved.kind, 'book');
    assert.equal(saved.note, '第二页怎么推导？');
    assert.equal(fs.readdirSync(path.join(root, 'inbox')).length, 1);
    assert.equal(saved.files.length, 2);
    for (const [i, name] of ['first.jpg', 'second.jpg'].entries()) {
      assert.deepEqual(fs.readFileSync(saved.files[i]), fs.readFileSync(path.join(root, name)));
    }
  });

  await t.test('Java 上传 40 页超过 32 MiB，中断不发布，重试只生成一组', async () => {
    const bin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : '';
    await execFile(path.join(bin, 'java'), ['-Djava.awt.headless=true', '-cp', root, 'study.math3.Transfer',
      net.address, String(port), tls.fingerprint, app.code, root, 'large'], { timeout: 60000 });
    const saved = latest(root);
    assert.equal(saved.files.length, 40);
    assert.equal(saved.note, '连续拍摄');
    assert.equal(fs.readdirSync(path.join(root, 'inbox')).length, 2);
    assert.deepEqual(fs.readdirSync(path.join(root, '.tmp', 'receiver')), []);
    for (const [i, file] of saved.files.entries()) {
      const source = i === 0 ? 'first.jpg' : i === 39 ? 'second.jpg' : 'large.jpg';
      assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(root, source)));
    }
  });

  await t.test('兼容整组上传，丢失回执重传不重复，第 9 页正常写入', async () => {
    const { result } = await request('pair', { 'X-Math3-Code': app.code });
    const headers = { Authorization: 'Bearer ' + result };
    const data = new FormData();
    data.set('id', crypto.randomUUID());
    data.set('note', '');
    data.set('kind', 'problem');
    const page = new Blob([fs.readFileSync(path.join(root, 'first.jpg'))], { type: 'image/jpeg' });
    for (let i = 0; i < 8; i++) data.append('page', page, '../../outside.jpg');
    const response = new Response(data);
    const bytes = Buffer.from(await response.arrayBuffer());
    headers['Content-Type'] = response.headers.get('content-type');
    const dropReply = (req, res) => {
      if (req.url === '/v1/batches') res.end = () => { res.destroy(); };
    };
    app.server.prependOnceListener('request', dropReply);
    await assert.rejects(request('batches', headers, bytes), { code: 'ECONNRESET' });
    const before = latest(root);
    assert.equal(before.files.length, 8);
    assert.equal(before.kind, 'problem');
    const retry = await request('batches', headers, bytes);
    assert.equal(retry.status, 200);
    assert.equal(retry.result, before.batch);
    assert.equal(fs.existsSync(path.join(root, 'outside.jpg')), false);
    data.set('id', crypto.randomUUID());
    data.append('page', page, '9.jpg');
    const nine = new Response(data);
    headers['Content-Type'] = nine.headers.get('content-type');
    assert.equal((await request('batches', headers, Buffer.from(await nine.arrayBuffer()))).status, 200);
    assert.equal(latest(root).files.length, 9);
    assert.equal(fs.readdirSync(path.join(root, 'inbox')).length, 4);
  });

  await t.test('分段拒绝跳页和越界，按顺序接收并读出第 100 页', async () => {
    const { result } = await request('pair', { 'X-Math3-Code': app.code });
    const id = crypto.randomUUID();
    const send = async (offset, count) => {
      const data = new FormData();
      data.set('id', id);
      data.set('note', '按页码排序');
      data.set('kind', 'book');
      const page = new Blob([fs.readFileSync(path.join(root, 'first.jpg'))], { type: 'image/jpeg' });
      for (let i = 0; i < count; i++) data.append('page', page, 'a.jpg');
      const body = new Response(data);
      return request('batches/parts', { Authorization: 'Bearer ' + result, 'X-Math3-Total': 100,
        'X-Math3-Offset': offset, 'Content-Type': body.headers.get('content-type') }, Buffer.from(await body.arrayBuffer()));
    };
    const before = latest(root);
    assert.equal((await send(1, 1)).status, 409);
    assert.equal((await send(0, 77)).result, 'next 77');
    assert.equal((await send(78, 22)).status, 409);
    assert.equal((await send(77, 24)).status, 400);
    assert.deepEqual(latest(root), before);
    assert.equal((await send(77, 23)).status, 200);
    const saved = latest(root);
    assert.equal(saved.files.length, 100);
    assert.equal(path.basename(saved.files[99]), '100.jpg');
    assert.equal(saved.note, '按页码排序');
  });

  const finalSession = await request('pair', { 'X-Math3-Code': app.code });
  await t.test('连续输错配对码后限流', async () => {
    for (let i = 0; i < 5; i++) await request('pair', { 'X-Math3-Code': '000000' });
    assert.equal((await request('pair', { 'X-Math3-Code': app.code })).status, 429);
  });

  await t.test('停止接收后清理未完成的分段，保留已发布批次', async () => {
    const before = latest(root);
    const data = new FormData();
    data.set('id', crypto.randomUUID());
    data.set('kind', 'book');
    data.set('note', '');
    data.set('page', new Blob([fs.readFileSync(path.join(root, 'first.jpg'))], { type: 'image/jpeg' }), 'a.jpg');
    const body = new Response(data);
    const part = await request('batches/parts', { Authorization: 'Bearer ' + finalSession.result,
      'X-Math3-Offset': 0, 'X-Math3-Total': 10, 'Content-Type': body.headers.get('content-type') },
      Buffer.from(await body.arrayBuffer()));
    assert.equal(part.result, 'next 1');
    assert.equal(fs.readdirSync(path.join(root, '.tmp', 'receiver')).length, 1);
    const closed = once(app.server, 'close');
    app.stop();
    await closed;
    assert.deepEqual(fs.readdirSync(path.join(root, '.tmp', 'receiver')), []);
    assert.deepEqual(latest(root), before);
  });
});
