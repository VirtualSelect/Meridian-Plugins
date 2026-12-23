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
        'pdf',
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
    const output = join(folder, 'input.pdf');
    const info = await lstat(output);
    if (!info.isFile() || info.size > 100 * 1024 * 1024) throw Error('输出文件无效');
    const pdf = await readFile(output);
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw Error('转换失败');
    return pdf;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
