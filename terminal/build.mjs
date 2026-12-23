import { build } from 'esbuild';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';

const folder = 'dist/runtime';
await mkdir(folder, { recursive: true });
const common = { bundle: true, legalComments: 'inline', logLevel: 'info' };
await build({
  ...common,
  entryPoints: ['engine/worker.mjs'],
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  outfile: folder + '/engine.cjs',
  // Optional native accelerators must never load unverified DLLs from the workstation.
  plugins: [
    {
      name: 'pure-js',
      setup(b) {
        b.onResolve({ filter: /^(cpu-features|.*\.node)$/ }, () => ({ path: 'optional', namespace: 'disabled' }));
        b.onLoad({ filter: /.*/, namespace: 'disabled' }, () => ({
          contents: 'throw Error("Optional native module disabled")',
        }));
      },
    },
  ],
});
await build({
  ...common,
  entryPoints: ['frontend/app.tsx'],
  platform: 'browser',
  target: 'chrome110',
  minify: true,
  format: 'iife',
  outfile: folder + '/terminal.js',
});
await copyFile('storage/directory.mjs', folder + '/directory.mjs');
const licenses = [await readFile('LICENSE', 'utf8').catch(() => readFile('../LICENSE', 'utf8'))];
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
for (const [dir, entry] of Object.entries(lock.packages)) {
  if (!dir || entry.dev || entry.optional) continue;
  const name = (await readdir(dir)).find((file) => /^licen[cs]e(\.md|\.txt)?$/i.test(file));
  if (!name) throw Error('Missing license for ' + dir);
  licenses.push(dir + ' ' + entry.version + '\n' + (await readFile(dir + '/' + name, 'utf8')));
}
await writeFile(folder + '/LICENSES.txt', licenses.join('\n\n'));
