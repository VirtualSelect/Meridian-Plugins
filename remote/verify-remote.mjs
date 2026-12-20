import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [fileName, hostVersion = '1.10.0'] = process.argv.slice(2);
if (!fileName) throw new Error('用法：node remote/verify-remote.mjs <组件包> [宿主版本]');
const bytes = await readFile(resolve(fileName));
const trust = createPublicKey(await readFile(join(import.meta.dirname, 'remote-signing.pub')));
if (bytes.length < 68) throw new Error('组件包过短。');
const length = bytes.readUInt32BE(0);
const signature = bytes.subarray(4, 68);
const body = bytes.subarray(68, 68 + length);
if (body.length !== length || !verify(null, body, trust, signature)) throw new Error('组件签名不匹配。');
const manifest = JSON.parse(body);
const value = version => version.split('.').reduce((total, part) => total * 1000000n + BigInt(part), 0n);
if (manifest.id !== 'remote-desktop' || manifest.platform !== 'win32-x64' || manifest.protocol !== 1 ||
    value(manifest.minimumHost) > value(hostVersion)) throw new Error('组件与宿主版本或平台不匹配。');
let offset = 68 + length;
for (const file of manifest.files) {
  const content = bytes.subarray(offset, offset + file.size);
  if (content.length !== file.size || createHash('sha256').update(content).digest('hex') !== file.sha256) {
    throw new Error('组件文件摘要不匹配：' + file.path);
  }
  offset += file.size;
}
if (offset !== bytes.length) throw new Error('组件包包含未声明内容。');
console.log('组件 v' + manifest.version + ' 验签通过，' + manifest.files.length +
  ' 个文件，宿主 >= ' + manifest.minimumHost);
