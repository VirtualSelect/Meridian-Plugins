import { mkdtemp, mkdir, writeFile, readFile, rm, lstat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readPackage } from './archive.mjs';

// The administrator supplies an absolute executable (sandbox wrapper on a server).
export async function officePDF(runner, bytes, type, signal) {
  if (!runner || !isAbsolute(runner) || !['docx', 'xlsx', 'pptx'].includes(type))
    throw Error('未配置 Office 组件或格式不支持');
  signal.throwIfAborted();
  readPackage(bytes, type);
  return runOffice(runner, bytes, type, 'pdf', signal);
}

const limit = 25 * 1024 * 1024;
const formats = new Map([
  ['doc', ['WordDocument']],
  ['xls', ['Workbook', 'Book']],
  ['ppt', ['PowerPoint Document']],
]);

// Bounded format preflight only. Never use a directory match as proof that a
// document is safe. Parsing the document still requires the isolated runner.
function checkCompoundFile(data, type) {
  const invalid = () => { throw Error('旧版 Office 文档损坏、格式不符或含不支持的内容'); };
  if (!(data instanceof Uint8Array) || data.length < 512 || data.length > limit) invalid();
  const bytes = Buffer.from(data);
  const version = bytes.readUInt16LE(26);
  const shift = bytes.readUInt16LE(30);
  if (bytes.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1' ||
      bytes.readUInt16LE(28) !== 0xfffe ||
      !((version === 3 && shift === 9) || (version === 4 && shift === 12))) invalid();
  const size = 1 << shift;
  const count = bytes.length / size - 1;
  if (!Number.isInteger(count) || count < 2) invalid();
  const sector = id => {
    if (!Number.isInteger(id) || id < 0 || id >= count) invalid();
    return bytes.subarray((id + 1) * size, (id + 2) * size);
  };
  const fatCount = bytes.readUInt32LE(44);
  if (!fatCount || fatCount > count) invalid();
  const fat = [];
  let table = bytes.subarray(76, 512);
  let next = bytes.readUInt32LE(68);
  while (fat.length < fatCount) {
    for (let i = 0; i < table.length && fat.length < fatCount; i += 4)
      fat.push(sector(table.readUInt32LE(i)));
    if (fat.length < fatCount) {
      const page = sector(next);
      table = page.subarray(0, size - 4);
      next = page.readUInt32LE(size - 4);
    }
  }
  let id = bytes.readUInt32LE(48);
  const seen = new Set();
  let matched = false;
  while (id !== 0xfffffffe) {
    if (seen.has(id) || seen.size >= 1024) invalid();
    seen.add(id);
    const page = sector(id);
    if (seen.size === 1 && page[66] !== 5) invalid();
    for (let offset = 0; offset < size; offset += 128) {
      const kind = page[offset + 66];
      if (!kind) continue;
      const length = page.readUInt16LE(offset + 64);
      if (length < 4 || length > 64 || length % 2 || page.readUInt16LE(offset + length - 2)) invalid();
      const name = page.toString('utf16le', offset, offset + length - 2);
      if (/^(VBA|_VBA_PROJECT_CUR|Macros|EncryptedPackage|EncryptionInfo|ObjectPool)$/i.test(name)) invalid();
      if (kind === 2 && formats.get(type).includes(name) && page.readUInt32LE(offset + 120)) matched = true;
    }
    const links = fat[Math.floor(id * 4 / size)];
    if (!links) invalid();
    id = links.readUInt32LE((id * 4) % size);
  }
  if (!matched) invalid();
  return bytes;
}

// Host must opt in separately and provide its own isolation wrapper.
export async function officeModern(runner, bytes, type, signal) {
  if (typeof runner !== 'string' || !isAbsolute(runner) || !formats.has(type))
    throw Error('未配置旧版 Office 隔离执行器或格式不支持');
  signal.throwIfAborted();
  return runOffice(runner, checkCompoundFile(bytes, type), type, type + 'x', signal);
}

async function runOffice(runner, bytes, type, target, signal) {
  const folder = await mkdtemp(join(tmpdir(), 'meridian-office-'));
  try {
    const profile = join(folder, 'profile');
    await mkdir(join(profile, 'user'), { recursive: true });
    await writeFile(
      join(profile, 'user', 'registrymodifications.xcu'),
      '<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>',
    );
    const input = join(folder, 'input.' + type);
    await writeFile(input, bytes, { flag: 'wx', mode: 0o600 });
    const { PATH, SystemRoot, WINDIR, LANG } = process.env;
    await promisify(execFile)(
      runner,
      [
        '-env:UserInstallation=' + pathToFileURL(profile).href,
        '--headless',
        '--norestore',
        '--nodefault',
        '--nofirststartwizard',
        '--convert-to',
        target,
        '--outdir',
        folder,
        input,
      ],
      {
        cwd: folder,
        windowsHide: true,
        timeout: 120000,
        killSignal: 'SIGKILL',
        signal,
        maxBuffer: 65536,
        env: {
          PATH,
          SystemRoot,
          WINDIR,
          LANG,
          HOME: folder,
          TMPDIR: folder,
          TEMP: folder,
          TMP: folder,
          USERPROFILE: folder,
        },
      },
    );
    const output = join(folder, 'input.' + target);
    const info = await lstat(output);
    if (target !== 'pdf') {
      signal.throwIfAborted();
      if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > limit) throw Error('输出文件无效');
      const result = await readFile(output, { signal });
      if (result.length !== info.size) throw Error('输出文件已变化');
      readPackage(result, target);
      signal.throwIfAborted();
      return result;
    }
    if (!info.isFile() || info.size > 100 * 1024 * 1024) throw Error('输出文件无效');
    const pdf = await readFile(output);
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw Error('转换失败');
    return pdf;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
