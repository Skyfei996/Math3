'use strict';

const { execFileSync } = require('node:child_process');
const { randomInt, randomBytes } = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { ROOT, Rejection, createInbox } = require('./inbox');

const PORT = 43821;
const DISCOVERY = 'MATH3_DISCOVER_1';
const isPrivate = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const ipNumber = ip => ip.split('.').reduce((v, part) => (v << 8) | Number(part), 0);

function network(requested) {
  const candidates = Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) =>
    addresses.filter(a => !a.internal && a.family === 'IPv4' && isPrivate(a.address))
      .map(a => ({ ...a, name })));
  const selected = requested ? candidates.find(a => a.address === requested) :
    candidates.find(a => /wi-?fi|wlan|无线/i.test(a.name)) || (candidates.length === 1 && candidates[0]);
  if (!selected) {
    const options = candidates.map(a => a.name + '  ' + a.address).join('\n');
    throw new Error('请连接家庭 Wi-Fi。若有多个网卡，请在命令行运行 Start.cmd 电脑的局域网地址。\n' + options);
  }
  return selected;
}

function identity() {
  const script = fs.readFileSync(path.join(__dirname, 'certificate.ps1'), 'utf8');
  const [key, fingerprint] = execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim().split(/\s+/);
  if (!/^[A-F0-9]{64}$/.test(fingerprint)) throw new Error('无法生成电脑识别码。');
  return { pfx: Buffer.from(key, 'base64'), fingerprint };
}

function receiver({ address, netmask, root = ROOT, tls = identity(), log = console.log }) {
  const { fingerprint, pfx } = tls;
  const local = ip => ip && ((ipNumber(ip) ^ ipNumber(address)) & ipNumber(netmask)) === 0;
  const tokens = new Set();
  const failures = new Map();
  const { receive, close } = createInbox(root);
  const uploading = new Set();
  let code;
  function newCode() {
    const previous = code;
    do { code = String(randomInt(100000, 1000000)); } while (code === previous);
    log('配对码    ' + code + '    （每次配对后更新）');
  }

  async function handle(req, res) {
    const ip = req.socket.remoteAddress;
    function reply(status, data) {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
        'Connection': 'close' });
      res.end(data);
    }
    if (!local(ip)) return reply(403, 'local');
    if (req.method === 'POST' && req.url === '/v1/pair') {
      const now = Date.now();
      const recent = (failures.get(ip) || []).filter(time => now - time < 60000);
      if (recent.length >= 5) return reply(429, 'wait');
      if (req.headers['x-math3-code'] !== code) {
        failures.set(ip, recent.concat(now));
        return reply(401, 'code');
      }
      failures.delete(ip);
      const token = randomBytes(32).toString('hex');
      tokens.add(token);
      log('\n手机已连接    ' + ip);
      newCode();
      return reply(200, token);
    }
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ') || !tokens.has(auth.slice(7))) return reply(401, 'pair');
    if (req.method === 'GET' && req.url === '/v1/status') return reply(200, 'ready');
    if (req.method !== 'POST' || !['/v1/batches', '/v1/batches/parts'].includes(req.url)) return reply(404, 'route');
    if (uploading.size >= 2 || uploading.has(auth)) return reply(503, 'busy');
    uploading.add(auth);
    try {
      const { name, next, kind, count } = await receive(req, auth);
      if (next) return reply(200, 'next ' + next);
      log('\n已收到' + (kind === 'book' ? '课本' : '题目') + '共 ' + count +
        ' 页。\n' + path.join(root, 'inbox', name) + '\n可以让 Agent 讲解最新一组了。');
      reply(200, name);
    } finally {
      uploading.delete(auth);
    }
  }

  const server = https.createServer({ pfx, passphrase: '', minVersion: 'TLSv1.2',
    requestTimeout: 90000, headersTimeout: 10000 }, (req, res) => {
    handle(req, res).catch(error => {
      if (!(error instanceof Rejection)) console.error('接收失败', error.message);
      if (!res.headersSent) {
        res.writeHead(error.status || 500, { Connection: 'close' });
        res.end(error.status ? error.message : 'save');
      }
    });
  });
  server.maxConnections = 16;
  server.once('close', close);
  server.setTimeout(90000, socket => socket.destroy());

  const discovery = dgram.createSocket('udp4');
  discovery.on('message', (message, remote) => {
    if (local(remote.address) && message.toString() === DISCOVERY) {
      discovery.send('MATH3_1 ' + address + ' ' + fingerprint, remote.port, remote.address);
    }
  });
  discovery.on('error', () => log('自动发现不可用，请在手机手动输入电脑地址。'));

  return {
    server,
    get code() { return code; },
    start(port = PORT) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, address, () => {
          const bound = server.address().port;
          log('\n  Math3    拍题到电脑\n\n请让手机和电脑连接同一个 Wi-Fi，保持本窗口开启。\n');
          log('电脑地址  ' + address);
          log('识别码    ' + fingerprint.slice(0, 12).match(/.{4}/g).join(' '));
          newCode();
          log('\n请先核对手机上的识别码，再输入配对码。关闭窗口或按 Ctrl+C 停止接收。');
          discovery.bind(bound, '0.0.0.0');
          resolve(bound);
        });
      });
    },
    stop() {
      discovery.close();
      server.close();
    }
  };
}

if (require.main === module) {
  (async () => {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('需要 Node.js 22 或更高版本。');
    const app = receiver(network(process.argv[2]));
    await app.start();
    process.once('SIGINT', () => app.stop());
  })().catch(error => {
    console.error(error.code === 'EADDRINUSE' ? '接收端已在运行，或端口 43821 被占用。' : error.message);
    process.exitCode = 1;
  });
}
module.exports = { identity, network, receiver, PORT, DISCOVERY };
