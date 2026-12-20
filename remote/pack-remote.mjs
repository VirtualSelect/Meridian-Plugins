import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const outputDirectory = resolve(process.env.PWB_BUILD_DIST_DIR || join(root, 'dist'));
const componentId = 'remote-desktop';
const publicKeyFile = join(root, 'remote', 'remote-signing.pub');
const version = process.env.PWB_REMOTE_VERSION || '1.0.0';
const source = process.env.PWB_REMOTE_SOURCE;
const keyFile = process.env.PWB_REMOTE_KEY;

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const versionValue = value => {
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)) throw new Error('组件版本必须是三段数字。');
  return value.split('.').reduce((total, part) => total * 1000000n + BigInt(part), 0n);
};
const invalid = message => new Error(message || '组件清单无效。');

function validPath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 220 &&
    path.split('/').every(part => /^[\w .@()+-]+$/.test(part) && !/[. ]$/.test(part) &&
      !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

async function walk(directory) {
  const paths = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isFile()) paths.push(item.name);
    else if (item.isDirectory()) {
      for (const sub of await walk(path)) paths.push(item.name + '/' + sub);
    } else throw invalid('组件目录中存在链接或特殊文件。');
  }
  return paths.sort();
}

function checkManifest(manifest) {
  if (manifest.id !== componentId || manifest.platform !== 'win32-x64' || manifest.protocol !== 1 ||
      !versionValue(manifest.version) || !versionValue(manifest.minimumHost) ||
      !/^https:\/\/[^\s]+$/.test(manifest.source) || !Array.isArray(manifest.files) ||
      manifest.files.length > 4096) throw invalid('组件清单字段无效。');
  const names = new Set(['component.pwb']);
  let size = 0;
  for (const file of manifest.files) {
    if (!validPath(file.path) || names.has(file.path.toLowerCase()) ||
        !Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw invalid('组件文件清单无效。');
    }
    names.add(file.path.toLowerCase());
    size += file.size;
  }
  if (size > 384 * 1024 * 1024 ||
      !['MeridianRemote.exe', 'LICENCE', 'BUILD.md'].every(name =>
        manifest.files.some(file => file.path === name && file.size > 0))) {
    throw invalid('组件缺少必要文件。');
  }
  return size;
}

async function main() {
  if (!keyFile || !source) throw new Error('请设置 PWB_REMOTE_KEY 和 PWB_REMOTE_SOURCE。');
  if (!/^https:\/\/[^\s]+$/.test(source)) throw new Error('PWB_REMOTE_SOURCE 必须是 HTTPS 地址。');
  const signer = createPrivateKey(await readFile(keyFile));
  if (signer.asymmetricKeyType !== 'ed25519') throw new Error('远控签名密钥必须是 Ed25519。');
  const expected = createPublicKey(await readFile(publicKeyFile));
  if (!expected.equals(createPublicKey(signer))) throw new Error('远控签名密钥与 remote-signing.pub 不匹配。');

  const directory = resolve(process.argv[2] || '');
  if (!(await lstat(directory)).isDirectory()) throw new Error('请指定远控构建输出目录。');
  const files = [];
  for (const path of await walk(directory)) {
    const bytes = await readFile(join(directory, path));
    files.push({ path, size: bytes.length, sha256: digest(bytes) });
  }
  const manifest = { id: componentId, version, minimumHost: '1.8.0', protocol: 1,
    platform: 'win32-x64', source, files };
  const size = checkManifest(manifest);
  const body = Buffer.from(JSON.stringify(manifest));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  await mkdir(outputDirectory, { recursive: true });
  const output = join(outputDirectory, 'meridian-remote-' + version + '-windows-x64.pwbremote');
  const handle = await open(output, 'wx');
  try {
    await handle.writeFile(Buffer.concat([header, sign(null, body, signer)]));
    await handle.writeFile(body);
    for (const file of files) {
      const bytes = await readFile(join(directory, file.path));
      if (digest(bytes) !== file.sha256) throw invalid('打包期间组件文件发生变化。');
      await handle.writeFile(bytes);
    }
  } catch (error) {
    await handle.close();
    await rm(output, { force: true });
    throw error;
  }
  await handle.close();
  console.log(output + ' (' + size + ' bytes)');
}

await main();
