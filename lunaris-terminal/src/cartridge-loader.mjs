import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { validateManifestV2, sha256Hex } from './v2-manifest-guard.mjs';

export function verifyCartridgeDir(d) {
  const m = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'));
  validateManifestV2(m);
  const seen = [];
  const walk = (r) => {
    for (const e of fs.readdirSync(path.join(d, r), { withFileTypes: true })) {
      const p = r ? r + '/' + e.name : e.name;
      if (e.isSymbolicLink()) throw Error('SYMLINK');
      if (e.isDirectory()) walk(p);
      else if (p !== 'manifest.json') seen.push(p);
    }
  };
  walk('');
  const k = Object.keys(m.files).sort();
  if (JSON.stringify(seen.sort()) !== JSON.stringify(k)) throw Error('FILES');
  for (const f of k) {
    if (sha256Hex(fs.readFileSync(path.join(d, f))) !== m.files[f]) throw Error('SHA:' + f);
  }
  return m;
}

export function startWebService(d, dataDir) {
  const m = verifyCartridgeDir(d);
  if (m.runtime !== 'web-service') throw Error('RUNTIME');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(24).toString('hex');
  const c = spawn(process.execPath, [path.join(d, m.entry)], {
    cwd: d,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH || '',
      QUIN_SERVICE_TOKEN: token,
      QUIN_SERVICE_PORT: '0',
      QUIN_SERVICE_DATA: dataDir
    }
  });
  return new Promise((res, rej) => {
    let b = '';
    const t = setTimeout(() => { c.kill(); rej(Error('TIMEOUT')); }, 8000);
    c.stdout.on('data', (x) => {
      b += x;
      const h = b.match(/^QUIN_SERVICE_READY_PORT=(\d+)$/m);
      if (h) { clearTimeout(t); res({ port: +h[1], token, stop: () => c.kill() }); }
    });
    c.on('exit', (code) => { clearTimeout(t); rej(Error('EXIT_' + code)); });
  });
}
