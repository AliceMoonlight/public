import crypto from 'node:crypto';
const ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
const HEX = /^[0-9a-f]{64}$/;

export const sha256Hex = (b) => crypto.createHash('sha256').update(b).digest('hex');

export function validateManifestV2(m) {
  if (!m || m.schema !== 'PANELS_PLUGIN_MANIFEST_V2') throw Error('BAD_SCHEMA');
  if (!ID.test(String(m.id || ''))) throw Error('BAD_ID');
  if (!['web', 'web-service'].includes(m.runtime)) throw Error('BAD_RUNTIME');
  if (m.autoStart !== false || m.bootCritical !== false) throw Error('BAD_FLAGS');
  if (!Array.isArray(m.capabilities)) throw Error('BAD_CAPS');
  const f = m.files;
  if (!f || typeof f !== 'object' || !(m.entry in f)) throw Error('BAD_FILES');
  if (m.runtime === 'web' && !(m.entry.startsWith('web/') && m.entry.endsWith('.html'))) throw Error('ENTRY');
  if (m.runtime === 'web-service' && !(m.entry.startsWith('service/') && m.entry.endsWith('.mjs'))) throw Error('ENTRY');
  for (const [k, v] of Object.entries(f)) {
    if (!k || k.startsWith('/') || k.includes('\\') || k.split('/').includes('..')) throw Error('PATH');
    if (m.runtime === 'web-service' && !k.startsWith('service/')) throw Error('SERVICE_DIR');
    if (!HEX.test(String(v))) throw Error('BAD_SHA256');
  }
  return true;
}
