import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { archiveName, buildPackage, catalog, envelope, hash, verified, verifyPackage } from './web-package.mjs';

const [source, output, ...options] = process.argv.slice(2);
if (!source || !output) throw Error('Usage: node scripts/pack-web-plugin.mjs <folder> <output> [--trial | previous.json]');
const trial = options.includes('--trial');
const key = trial ? generateKeyPairSync('ed25519').privateKey :
  createPrivateKey(await readFile(process.env.MERIDIAN_WEB_SIGNING_KEY));
const pub = createPublicKey(key);
const previous = !trial && options[0] ? verified(await readFile(options[0]), pub) : null;
const directory = resolve(output);
const bundle = await buildPackage(source, key);
const meta = verifyPackage(bundle.bytes, pub);
await mkdir(directory, { recursive: true });
const checks = [];
async function emit(name, data) {
  await writeFile(join(directory, name), data, { flag: 'wx' });
  checks.push(hash(data) + '  ' + name);
}
await emit(archiveName(meta), bundle.bytes);
await emit('web-plugins.pub', pub.export({ type: 'spki', format: 'pem' }));
await emit(meta.id + '.json', envelope({ format: 'meridian-web-entry-v1', entry: bundle.entry }, key));
const entries = [bundle.entry];
const root = resolve(import.meta.dirname, '..');
if (trial && meta.id === 'markdown-editor') {
  await import('../examples/web-greeting/build.mjs');
  const sample = await buildPackage(join(root, 'examples/web-greeting'), key);
  await emit(archiveName(sample.entry), sample.bytes);
  entries.push(sample.entry);
}
await emit('web-plugins-v1.json', catalog(entries, key, previous));
await emit('LICENSES.txt', await readFile(join(source, 'dist/LICENSES.txt')));
const archive = meta.id + '-' + meta.version + '-source.tar.gz';
execFileSync('git', ['archive', '--format=tar.gz', '-o', join(directory, archive),
  'HEAD', meta.id, 'web-sdk', 'scripts', 'examples/web-greeting', 'LICENSE'], { cwd: root });
checks.push(hash(await readFile(join(directory, archive))) + '  ' + archive);
await writeFile(join(directory, 'SHA256SUMS'), checks.join('\n') + '\n', { flag: 'wx' });
console.log(trial ? 'Local trial package (ephemeral signing key)' : 'Signed release', archiveName(meta));
