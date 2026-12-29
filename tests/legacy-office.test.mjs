import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { zipSync, strToU8 } from 'fflate';
import { officeModern, officePDF } from '../office/server.mjs';

const streams = { doc: 'WordDocument', xls: 'Workbook', ppt: 'PowerPoint Document' };
const parts = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
const signal = new AbortController().signal;
const runnerTest = process.platform === 'win32' ? test.skip : test; // Temporary POSIX shebang executable.

// Directory and FAT only, with a placeholder stream. No Office installation.
function compound(type, extra) {
  const data = Buffer.alloc(11 * 512);
  data.write('d0cf11e0a1b11ae1', 'hex');
  data.writeUInt16LE(3, 26);
  data.writeUInt16LE(0xfffe, 28);
  data.writeUInt16LE(9, 30);
  data.writeUInt32LE(1, 44);
  data.writeUInt32LE(1, 48);
  data.writeUInt32LE(0, 76);
  data.writeUInt32LE(0xfffffffd, 512);
  data.writeUInt32LE(0xfffffffe, 516);
  for (let i = 2; i < 10; i++) data.writeUInt32LE(i === 9 ? 0xfffffffe : i + 1, 512 + i * 4);
  for (const [i, name] of ['Root Entry', streams[type], extra].entries()) {
    if (!name) continue;
    const pos = 1024 + i * 128;
    data.write(name, pos, 'utf16le');
    data.writeUInt16LE((name.length + 1) * 2, pos + 64);
    data[pos + 66] = i ? 2 : 5;
    if (i) {
      data.writeUInt32LE(2, pos + 116);
      data.writeUInt32LE(4096, pos + 120);
    }
  }
  return data;
}

function modern(type, extra = {}) {
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    [parts[type]]: strToU8('<test/>'),
    ...extra,
  }));
}

async function fake(t, target, data, action = 'write') {
  const dir = await mkdtemp(join(tmpdir(), 'legacy-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const trace = join(dir, 'trace');
  const runner = join(dir, 'runner.cjs');
  await writeFile(runner, `#!${process.execPath}
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const target = args[args.indexOf('--convert-to') + 1];
    if (target !== ${JSON.stringify(target)} || !args.includes('--headless') ||
        !fs.existsSync('profile/user/registrymodifications.xcu') ||
        !fs.existsSync(args.at(-1)) || fs.realpathSync(args.at(-2)) !== fs.realpathSync('.')) process.exit(2);
    fs.writeFileSync(${JSON.stringify(trace)}, process.cwd());
    const output = 'input.' + target;
    switch (${JSON.stringify(action)}) {
      case 'wait': setTimeout(() => process.exit(1), 5000); break;
      case 'directory': fs.mkdirSync(output); break;
      case 'fail': process.exit(3); break;
      default: fs.writeFileSync(output, Buffer.from('${data.toString('base64')}', 'base64'));
    }
  `, { mode: 0o700 });
  return { runner, trace };
}

async function cleaned(trace) {
  const path = await readFile(trace, 'utf8');
  await assert.rejects(readFile(join(path, 'profile/user/registrymodifications.xcu')), { code: 'ENOENT' });
}

for (const type of Object.keys(streams)) {
  runnerTest(type + ' converts only to its editable counterpart', async t => {
    const target = type + 'x';
    const output = modern(target);
    const { runner, trace } = await fake(t, target, output);
    const input = compound(type);
    assert.deepEqual(await officeModern(runner, input, type, signal), output);
    assert.deepEqual(input, compound(type));
    await cleaned(trace);
  });
}

test('invalid inputs never reach the runner', async t => {
  const { runner, trace } = await fake(t, 'docx', modern('docx'));
  const input = compound('doc');
  await assert.rejects(officeModern('relative', input, 'doc', signal), /隔离执行器/);
  await assert.rejects(officeModern(runner, input, 'docx', signal), /格式不支持/);
  await assert.rejects(officeModern(runner, input, 'xls', signal), /格式不符/);
  await assert.rejects(officeModern(runner, input, 'doc', AbortSignal.abort()), { name: 'AbortError' });
  const loop = compound('doc');
  loop.writeUInt32LE(1, 516);
  for (const bad of [null, {}, input.subarray(0, 512), Buffer.alloc(1024), loop, compound('doc', 'VBA')])
    await assert.rejects(officeModern(runner, bad, 'doc', signal), /格式不符/);
  await assert.rejects(readFile(trace), { code: 'ENOENT' });
});

runnerTest('wrong, active or missing output is discarded', async t => {
  for (const [data, action, message] of [
    [modern('xlsx'), 'write', /文档包/],
    [modern('docx', { 'word/vbaProject.bin': strToU8('placeholder') }), 'write', /文档包/],
    [Buffer.alloc(0), 'directory', /输出文件无效/],
    [Buffer.alloc(0), 'fail', /Command failed/],
  ]) {
    const { runner, trace } = await fake(t, 'docx', data, action);
    await assert.rejects(officeModern(runner, compound('doc'), 'doc', signal), message);
    await cleaned(trace);
  }
});

runnerTest('running conversion can be cancelled', async t => {
  const { runner, trace } = await fake(t, 'pptx', Buffer.alloc(0), 'wait');
  const controller = new AbortController();
  const done = assert.rejects(officeModern(runner, compound('ppt'), 'ppt', controller.signal), { name: 'AbortError' });
  await Promise.all([done, (async () => {
    for (let i = 0; i < 100 && !(await readFile(trace).catch(() => null)); i++) await delay(20);
    controller.abort();
  })()]);
  await cleaned(trace);
});

runnerTest('existing PDF target remains unchanged', async t => {
  const pdf = Buffer.from('%PDF-test');
  const { runner, trace } = await fake(t, 'pdf', pdf);
  assert.deepEqual(await officePDF(runner, modern('docx'), 'docx', signal), pdf);
  await cleaned(trace);
});
