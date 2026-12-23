import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import manifest from './manifest.json' with { type: 'json' };
import pkg from './package.json' with { type: 'json' };

const key = createPrivateKey(
  process.env.MERIDIAN_TERMINAL_SIGNING_KEY || (await readFile(process.env.MERIDIAN_TERMINAL_KEY))
);
const trust = createPublicKey(await readFile('terminal-signing.pub'));
assert.equal(key.asymmetricKeyType, 'ed25519');
assert(createPublicKey(key).equals(trust), 'Terminal signing key mismatch');
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
assert.equal(pkg.version, manifest.version);
const tag = 'terminal-v' + manifest.version;
const name = 'meridian-terminal-' + manifest.version + '-windows-x64.pwbplugin';
const archive = 'meridian-terminal-source.tar.gz';
const source = 'https://github.com/VirtualSelect/Meridian-Plugins/releases/download/' + tag + '/' + archive;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
execFileSync(
  'tar',
  [
    '-czf',
    'dist/' + archive,
    'engine',
    'frontend',
    'sftp',
    'storage',
    'protocol',
    'tests',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'manifest.json',
    'terminal-signing.pub',
    'README.md',
    'build.mjs',
    'package.mjs',
    '-C',
    existsSync('LICENSE') ? '.' : '..',
    'LICENSE',
  ],
  { windowsHide: true }
);
const sourceSha256 = sha256(await readFile('dist/' + archive));
const files = [],
  contents = [];
for (const path of ['directory.mjs', 'engine.cjs', 'terminal.css', 'terminal.js', 'LICENSES.txt']) {
  const bytes = await readFile('dist/runtime/' + path);
  files.push({ path, size: bytes.length, sha256: sha256(bytes) });
  contents.push(bytes);
}
const data = Buffer.from(JSON.stringify({ ...manifest, source, sourceSha256, files }));
const prefix = Buffer.alloc(4);
prefix.writeUInt32BE(data.length);
const pack = Buffer.concat([prefix, sign(null, data, key), data, ...contents]);
assert(verify(null, data, trust, pack.subarray(4, 68)));
await writeFile('dist/' + name, pack);
const entry = { id: manifest.id, version: manifest.version, size: pack.length, sha256: sha256(pack) };
const message = Buffer.from('Meridian terminal v1\n' + JSON.stringify(entry));
const signature = sign(null, message, key).toString('base64');
assert(verify(null, message, trust, Buffer.from(signature, 'base64')));
const index = JSON.stringify({ entry, signature }, null, 2) + '\n';
await writeFile('dist/terminal.json', index);
await writeFile(
  'dist/SHA256SUMS',
  [entry.sha256 + '  ' + name, sha256(index) + '  terminal.json', sourceSha256 + '  ' + archive].join('\n') + '\n'
);
console.log(name, entry.sha256);
