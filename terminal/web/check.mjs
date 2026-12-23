import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import sources from './sources.json' with { type: 'json' };

const root = fileURLToPath(new URL('../', import.meta.url));
const stage = await mkdtemp(join(root, 'dist-web-'));
try {
  for (const [kind, files] of Object.entries(sources)) {
    for (const file of files) {
      if (!/^(frontend|protocol|engine|sftp|storage)\/[a-z]+\.(tsx?|mjs|css)$/.test(file)) throw Error(file);
      await mkdir(dirname(join(stage, file)), { recursive: true });
      await copyFile(join(root, kind === 'web' ? 'web' : '', file), join(stage, file));
    }
  }
  await copyFile(join(root, 'tsconfig.json'), join(stage, 'tsconfig.json'));
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit'], {
    cwd: stage, stdio: 'inherit',
  });
  await build({
    absWorkingDir: stage, entryPoints: ['frontend/app.tsx'], outfile: 'terminal.js',
    bundle: true, write: false, minify: true, format: 'iife', target: 'chrome110',
    jsx: 'automatic', charset: 'utf8', legalComments: 'inline',
  });
} finally {
  await rm(stage, { recursive: true, force: true });
}
