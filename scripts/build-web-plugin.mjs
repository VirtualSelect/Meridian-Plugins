import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const folder = process.argv[2] || 'markdown-editor';
await import(pathToFileURL(resolve(folder, 'build.mjs')).href);
