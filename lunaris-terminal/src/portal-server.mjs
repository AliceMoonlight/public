#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { verifyCartridgeDir, startWebService } from './cartridge-loader.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(dir, '..');
const DATA = path.join(ROOT, 'data');
const CART = path.join(ROOT, 'cartridges');
const UI = path.join(dir, 'ui', 'index.html');
const PORT = Number(process.env.LUNARIS_PORT || process.argv.find((a, i, x) => x[i - 1] === '--port') || 4778);

const running = new Map();
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
fs.mkdirSync(CART, { recursive: true, mode: 0o700 });

const cfgP = path.join(DATA, 'companion-config.json');
const def = {
  chatgptBaseUrl: '',
  chatgptApiKey: '',
  chatgptModel: 'gpt-4o',
  cloudflareWorkerUrl: '',
  systemPrompt: 'You are the Lunaris Companion inside the Aether Bay terminal by Lunaris Systems.'
};
const loadCfg = () => { try { return { ...def, ...JSON.parse(fs.readFileSync(cfgP, 'utf8')); } } catch { return { ...def }; } };
const saveCfg = (c) => fs.writeFileSync(cfgP, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });

const J = (r, c, o) => { const b = Buffer.from(JSON.stringify(o)); r.writeHead(c, { 'Content-Type': 'application/json', 'Content-Length': b.length }); r.end(b); };
const T = (r, c, b, t = 'text/plain; charset=utf-8') => { b = Buffer.from(b); r.writeHead(c, { 'Content-Type': t, 'Content-Length': b.length }); r.end(b); };
const body = (req) => new Promise((res, rej) => { const a = []; req.on('data', d => a.push(d)); req.on('end', () => res(Buffer.concat(a))); req.on('error', rej); });

const list = () => fs.readdirSync(CART, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => {
  try {
    const m = verifyCartridgeDir(path.join(CART, d.name));
    return { id: m.id, runtime: m.runtime, entry: m.entry, running: running.has(m.id), name: m.name || m.id, version: m.version };
  } catch (e) { return { id: d.name, error: String(e.message || e) }; }
});

async function start(id) {
  if (running.has(id)) return { id, already: true, port: running.get(id).port };
  const m = verifyCartridgeDir(path.join(CART, id));
  if (m.runtime === 'web-service') {
    const h = await startWebService(path.join(CART, id), path.join(DATA, 'svc-' + id));
    running.set(id, { port: h.port, token: h.token, stop: h.stop, runtime: 'web-service' });
    return { id, port: h.port, runtime: 'web-service' };
  }
  running.set(id, { runtime: 'web', stop: () => {} });
  return { id, runtime: 'web' };
}

function proxy(req, res, id, rest) {
  const r = running.get(id);
  if (!r || r.runtime !== 'web-service') return J(res, 404, { error: 'not_running' });
  const u = new URL(req.url, 'http://x');
  const h = { ...req.headers, host: `127.0.0.1:${r.port}`, 'x-quin-service-token': r.token };
  delete h['content-length'];
  const p = http.request(`http://127.0.0.1:${r.port}/${rest}${u.search || ''}`, { method: req.method, headers: h }, pr => {
    res.writeHead(pr.statusCode, pr.headers); pr.pipe(res);
  });
  p.on('error', e => J(res, 502, { error: String(e.message || e) }));
  req.pipe(p);
}

function web(res, id, rest) {
  const d = path.join(CART, id);
  const m = verifyCartridgeDir(d);
  if (m.runtime !== 'web') return J(res, 400, { error: 'not_web' });
  let rel = rest || m.entry;
  if (rel.endsWith('/')) rel += path.basename(m.entry);
  if (!rel || rel.includes('..')) return J(res, 400, { error: 'bad' });
  const fp = path.join(d, rel);
  if (!fp.startsWith(d) || !fs.existsSync(fp)) return J(res, 404, { error: 'missing' });
  const e = path.extname(fp);
  const t = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[e] || 'application/octet-stream';
  T(res, 200, fs.readFileSync(fp), t);
}

const MAX_ENTRIES = 200;
const MAX_TOTAL = 32 * 1024 * 1024;
const MAX_FILE = 12 * 1024 * 1024;
const MAX_NAME = 240;

function checkLimits(root) {
  let entries = 0;
  let total = 0;
  const walk = (d, rel = '') => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (r.length > MAX_NAME) throw Error('NAME_TOO_LONG:' + r);
      if (e.isSymbolicLink()) throw Error('SYMLINK');
      if (e.isDirectory()) walk(p, r);
      else {
        entries++;
        const sz = fs.statSync(p).size;
        if (sz > MAX_FILE) throw Error('FILE_TOO_LARGE:' + r);
        total += sz;
        if (total > MAX_TOTAL) throw Error('TOTAL_TOO_LARGE');
        if (entries > MAX_ENTRIES) throw Error('TOO_MANY_ENTRIES');
      }
    }
  };
  walk(root);
}

async function install(zip) {
  if (!zip || zip.includes('..')) throw Error('BAD_ZIP');
  const abs = path.resolve(zip);
  if (!fs.existsSync(abs)) throw Error('ZIP_MISSING');
  const st = fs.statSync(abs);
  if (st.size > MAX_TOTAL) throw Error('ZIP_TOO_LARGE');
  const tmp = fs.mkdtempSync(path.join(DATA, 'i-'));
  try {
    await new Promise((res, rej) => {
      const p = spawn('unzip', ['-qq', '-o', abs, '-d', tmp], { stdio: 'ignore' });
      p.on('exit', c => c === 0 ? res() : rej(Error('UNZIP')));
    }).catch(() => new Promise((res, rej) => {
      const p = spawn('python3', ['-c', 'import zipfile,sys;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', abs, tmp], { stdio: 'ignore' });
      p.on('exit', c => c === 0 ? res() : rej(Error('PYUNZIP')));
    }));
    checkLimits(tmp);
    let md = null;
    const walk = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isFile() && e.name === 'manifest.json') { md = d; return; }
        if (e.isDirectory()) walk(p);
      }
    };
    walk(tmp);
    if (!md) throw Error('NO_MANIFEST');
    const m = verifyCartridgeDir(md);
    const dest = path.join(CART, m.id);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(md, dest, { recursive: true });
    return m.id;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function companionChat(msg) {
  msg = String(msg || '').trim();
  const cfg = loadCfg();
  if (cfg.chatgptApiKey && cfg.chatgptBaseUrl) {
    try {
      const r = await fetch(cfg.chatgptBaseUrl.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.chatgptApiKey },
        body: JSON.stringify({
          model: cfg.chatgptModel,
          messages: [
            { role: 'system', content: cfg.systemPrompt },
            { role: 'user', content: msg }
          ]
        })
      });
      const j = await r.json();
      return { role: 'assistant', source: 'chatgpt', text: j.choices?.[0]?.message?.content || JSON.stringify(j).slice(0, 400) };
    } catch (e) {
      return { role: 'assistant', source: 'lunaris', text: 'ChatGPT link failed: ' + e.message };
    }
  }
  if (cfg.cloudflareWorkerUrl) {
    try {
      const r = await fetch(cfg.cloudflareWorkerUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg })
      });
      const j = await r.json();
      return { role: 'assistant', source: 'cloudflare', text: j.text || j.reply || JSON.stringify(j).slice(0, 400) };
    } catch (e) {
      return { role: 'assistant', source: 'lunaris', text: 'Cloudflare worker failed: ' + e.message };
    }
  }
  return {
    role: 'assistant',
    source: 'lunaris',
    text: 'Lunaris Companion online. ChatGPT account link and Cloudflare AI worker hooks are ready — supply credentials when the time is appropriate. Cartridges remain fully interchangeable.'
  };
}

export function createServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return T(res, 200, fs.readFileSync(UI), 'text/html; charset=utf-8');
      if (req.method === 'GET' && p === '/api/status') return J(res, 200, {
        ok: true,
        product: 'Lunaris Terminal',
        company: 'Lunaris Systems',
        codename: 'Aether Bay',
        version: '0.1.1',
        node: process.version,
        port: server.address()?.port,
        cartridges: list(),
        running: [...running.keys()]
      });
      if (req.method === 'GET' && p === '/api/cartridges') return J(res, 200, { cartridges: list() });
      if (req.method === 'POST' && p === '/api/cartridges/start') return J(res, 200, await start(JSON.parse((await body(req)).toString() || '{}').id));
      if (req.method === 'POST' && p === '/api/cartridges/install-zip') return J(res, 200, { id: await install(JSON.parse((await body(req)).toString() || '{}').path) });
      if (req.method === 'POST' && p === '/api/companion/chat') {
        const b = JSON.parse((await body(req)).toString() || '{}');
        return J(res, 200, await companionChat(b.message || b.text || ''));
      }
      if (req.method === 'GET' && p === '/api/config') return J(res, 200, loadCfg());
      if (req.method === 'POST' && p === '/api/config') {
        const c = { ...loadCfg(), ...JSON.parse((await body(req)).toString() || '{}') };
        saveCfg(c);
        return J(res, 200, { saved: true, config: c });
      }
      const cm = p.match(/^\/cartridge\/([a-z0-9-]{2,63})\/?(.*)$/);
      if (cm) {
        const id = cm[1], rest = cm[2] || '';
        if (!running.has(id)) await start(id);
        const r = running.get(id);
        if (r.runtime === 'web-service') return proxy(req, res, id, rest);
        return web(res, id, rest);
      }
      J(res, 404, { error: 'not_found' });
    } catch (e) { J(res, 400, { error: String(e.message || e) }); }
  });
  server.shutdown = async () => {
    for (const [, r] of running) { try { r.stop && r.stop(); } catch {} }
    running.clear();
    await new Promise(r => server.close(r));
  };
  return server;
}

export async function listen(port = PORT) {
  const s = createServer();
  await new Promise(r => s.listen(port, '127.0.0.1', r));
  return s;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await listen(PORT);
  console.log('Lunaris Terminal (Aether Bay) → http://127.0.0.1:' + s.address().port + '/');
}
