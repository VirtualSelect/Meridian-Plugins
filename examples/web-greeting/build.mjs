import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
const dir = import.meta.dirname;
await mkdir(join(dir, 'dist'), { recursive: true });
for (const name of ['hello.js', 'icon.svg']) {
  await copyFile(join(dir, name), join(dir, 'dist', name));
}
await copyFile(join(dir, '../../LICENSE'), join(dir, 'dist/LICENSES.txt'));
