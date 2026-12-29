import { createHash, sign, verify } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const archiveName = m => m.id + '-' + m.version + '.pwbplugin';
const channel = 'https://github.com/VirtualSelect/Meridian-Plugins/releases/download/';

export function envelope(value, key) {
  const body = JSON.stringify(value);
  assert.equal(key.asymmetricKeyType, 'ed25519');
  return Buffer.from(JSON.stringify({ body, signature: sign(null, Buffer.from(body), key).toString('base64') }));
}

export function verified(bytes, key) {
  const { body, signature } = JSON.parse(bytes);
  assert.equal(key.asymmetricKeyType, 'ed25519');
  assert(verify(null, Buffer.from(body), key, Buffer.from(signature, 'base64')), 'Invalid Web signature');
  return JSON.parse(body);
}

export async function buildPackage(folder, key, override = {}) {
  const manifest = { ...JSON.parse(await readFile(join(folder, 'manifest.json'))), ...override };
  assert(/^(markdown-editor|web-[a-z][a-z0-9-]{0,43})$/.test(manifest.id));
  assert(/^\d+\.\d+\.\d+$/.test(manifest.version));
  assert.equal(manifest.webApiVersion, 1);
  assert.equal(manifest.type, 'web');
  const files = [], contents = [];
  const dir = join(folder, 'dist');
  async function collect(prefix) {
    const entries = await readdir(join(dir, prefix), { withFileTypes: true });
    for (const entry of entries.sort((a,b) => a.name < b.name ? -1 : 1)) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) await collect(path + '/');
      else {
        assert(entry.isFile() && /^[\w./-]+\.(js|css|woff2|txt|png|svg|json)$/.test(path), 'Unknown resource ' + path);
        const data = await readFile(join(dir, path));
        files.push({ path, size: data.length, sha256: hash(data) });
        contents.push(data);
      }
    }
  }
  await collect('');
  for (const file of [manifest.entry, manifest.icon, 'LICENSES.txt']) assert(files.some(row => row.path === file));
  const payload = Buffer.concat(contents);
  assert(payload.length <= 32 * 1024 * 1024 && files.length <= 512);
  const compressed = gzipSync(payload);
  const signed = envelope({ format: 'meridian-web-v1', manifest, files, encoding: 'gzip', payloadHash:hash(compressed) }, key);
  const header = Buffer.alloc(10);
  header.write('MWEB1\n');
  header.writeUInt32LE(signed.length, 6);
  assert(signed.length <= 256 * 1024);
  const bytes = Buffer.concat([header, signed, compressed]);
  assert(bytes.length <= 32 * 1024 * 1024);
  const url = channel + manifest.id + '-v' + manifest.version + '/' + archiveName(manifest);
  return { bytes, entry: { ...manifest, size: bytes.length, sha256: hash(bytes), url } };
}

export function verifyPackage(bytes, key) {
  assert.equal(bytes.subarray(0, 6).toString(), 'MWEB1\n');
  let offset = 10 + bytes.readUInt32LE(6);
  const pkg = verified(bytes.subarray(10, offset), key);
  assert.equal(pkg.format, 'meridian-web-v1');
  assert.equal(pkg.encoding, 'gzip');
  assert.equal(hash(bytes.subarray(offset)), pkg.payloadHash);
  const payload = gunzipSync(bytes.subarray(offset), { maxOutputLength: 32 * 1024 * 1024 });
  offset = 0;
  for (const file of pkg.files) {
    assert.equal(hash(payload.subarray(offset, offset + file.size)), file.sha256, file.path);
    offset += file.size;
  }
  assert.equal(offset, payload.length);
  return pkg.manifest;
}

export function catalog(entries, key, previous) {
  if (previous) assert.equal(previous.format, 'meridian-web-catalog-v1');
  const versions = new Map(previous?.entries.map(entry => [entry.id, entry]));
  const revoked = previous?.revoked || [];
  for (const entry of entries) {
    const old = versions.get(entry.id);
    if (old) assert(entry.version.localeCompare(old.version, 'en', { numeric: true }) > 0, 'Version must increase');
    assert(!revoked.some(x => x.id === entry.id && x.version === entry.version));
    versions.set(entry.id, entry);
  }
  return envelope({ format: 'meridian-web-catalog-v1', sequence: (previous?.sequence || 0) + 1,
    expires: Date.now() + 180 * 86400000, entries: [...versions.values()], revoked }, key);
}
