import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { prompts } from '../document-ai/index.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entries = {
  'pdf-tools': 'pdf',
  'document-converter': 'converter',
  'image-tools': 'images',
  ocr: 'ocr',
  'document-ai': null,
};
export async function pack(id, version, key) {
  if (
    !Object.hasOwn(entries, id) ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
    key.asymmetricKeyType !== 'ed25519'
  )
    throw Error('Invalid office package, version or Ed25519 key');
  const entry = entries[id];
  const payload = entry
    ? (
        await build({
          stdin: { contents: 'export {' + entry + " as run} from './office/index.mjs'", resolveDir: root },
          platform: 'browser',
          bundle: true,
          write: false,
          format: 'esm',
          target: 'es2022',
          minify: true,
          legalComments: 'inline',
          charset: 'utf8',
        })
      ).outputFiles[0].text
    : prompts;
  const notices = await readFile(join(root, 'dist/office/LICENSES.txt'), 'utf8');
  const body = JSON.stringify({ type: 'meridian-office', abi: 1, id, version, payload, notices });
  const signature = sign(null, Buffer.from(body), key).toString('base64');
  return Buffer.from(JSON.stringify({ body, signature }));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [version, folder, ...ids] = process.argv.slice(2);
  if (!folder || !process.env.MERIDIAN_OFFICE_SIGNING_KEY)
    throw Error('Set MERIDIAN_OFFICE_SIGNING_KEY and pass VERSION NEW_DIRECTORY [id ...]');
  const key = createPrivateKey(await readFile(process.env.MERIDIAN_OFFICE_SIGNING_KEY));
  const pins = {};
  await mkdir(folder);
  for (const id of ids.length ? ids : Object.keys(entries)) {
    const bytes = await pack(id, version, key);
    await writeFile(join(folder, id + '.moffice'), bytes, { flag: 'wx' });
    pins[id] = createHash('sha256').update(bytes).digest('hex');
  }
  await writeFile(join(folder, 'pins.json'), JSON.stringify(pins, null, 2) + '\n', { flag: 'wx' });
}
