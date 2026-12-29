import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const dir = 'dist/office/';
await mkdir(dir, { recursive: true });
const licences = new Set();
for (const [entry, platform, outfile] of [
  ['office/index', 'browser', 'tools.js'],
  ['office/server', 'node', 'engine.mjs'],
  ['document-translator/index', 'browser', 'translator.js'],
]) {
  const result = await build({
    entryPoints: [entry + '.mjs'],
    outfile: dir + outfile,
    platform,
    format: 'esm',
    bundle: true,
    charset: 'utf8',
    target: platform === 'node' ? 'node22' : 'es2022',
    // The PDF writer's data contains a required space before a newline.
    // Emit escaped strings for this bundle so whitespace tools cannot eat it.
    supported: outfile === 'translator.js' ? { 'template-literal': false } : undefined,
    metafile: true,
    minify: true,
    legalComments: 'inline',
  });
  for (const file of Object.keys(result.metafile.inputs)) {
    const id = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
    if (id) licences.add(id);
  }
}
const assets = {
  'pdf.worker.js': 'pdfjs-dist/build/pdf.worker.min.mjs',
  'ocr-worker.js': 'tesseract.js/dist/worker.min.js',
  'ocr-core.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
  ...Object.fromEntries(
    ['chi_sim', 'eng'].map((lang) => [
      lang + '.traineddata.gz',
      '@tesseract.js-data/' + lang + '/4.0.0_best_int/' + lang + '.traineddata.gz',
    ]),
  ),
};
for (const [file, source] of Object.entries(assets)) await copyFile('node_modules/' + source, dir + file);
const notices = [await readFile('LICENSE', 'utf8')];
for (const name of [
  ...new Set([...licences, 'tesseract.js-core', '@tesseract.js-data/chi_sim', '@tesseract.js-data/eng']),
].sort()) {
  const folder = 'node_modules/' + name + '/';
  const pkg = JSON.parse(await readFile(folder + 'package.json', 'utf8'));
  const file = (await readdir(folder)).find((n) => /^licen[cs]e(\.txt|\.md)?$/i.test(n));
  notices.push(
    name +
      ' ' +
      pkg.version +
      ' · ' +
      pkg.license +
      '\n' +
      (file ? await readFile(folder + file, 'utf8') : pkg.repository?.url || ''),
  );
}
notices.push(
  'OCR traineddata: https://github.com/tesseract-ocr/tessdata_fast · Apache-2.0 (see Apache license above)',
);
await writeFile(
  dir + 'LICENSES.txt',
  notices
    .join('\n\n')
    .replace(/[ \t]+$/gm, '')
    .trimEnd() + '\n',
);
const advanced = ['advanced.py', 'requirements.txt'];
for (const name of advanced) await copyFile('document-converter/' + name, dir + name);
const files = {};
for (const name of ['tools.js', 'translator.js', 'engine.mjs', 'LICENSES.txt', ...advanced, ...Object.keys(assets)]) {
  files[name] = createHash('sha256')
    .update(await readFile(dir + name))
    .digest('hex');
}
await writeFile(dir + 'manifest.json', JSON.stringify({ version: 1, files }, null, 2) + '\n');
