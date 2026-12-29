import { readFile } from 'node:fs/promises';
import { createPublicKey } from 'node:crypto';
import { verifyPackage } from './web-package.mjs';
const [file, pem] = process.argv.slice(2);
const plugin = verifyPackage(await readFile(file), createPublicKey(await readFile(pem)));
console.log(plugin.id, plugin.version, plugin.permissions);
