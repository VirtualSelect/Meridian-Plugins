import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validate, validateListing } from '../scripts/validate.mjs';

const root = join(import.meta.dirname, '..');
const spec = { id: 'ext-queue', title: '评审', sdk: 1, version: '1.0.0', minHost: '1.9.0',
  type: 'review', channels: ['reviews'], mapping: { id: 'ref', title: 'subject', startAt: 'date' } };
const row = { ref: 'P-01', subject: '检查记录', date: '2028-02-29' };
const run = (cwd, ...args) => spawnSync(process.execPath, ['scripts/plugin.mjs', ...args],
  { cwd, encoding: 'utf8', env: { ...process.env, MERIDIAN_HOST_VERSION: '1.9.0' } });

test('宿主范围含首尾，编号和版本保持严格格式', () => {
  validate({ ...spec, maxHost: '1.9.0' }, [row]);
  for (const edit of [{ id: 'weather' }, { id: 'ext-a/..' }, { sdk: 2 }, { version: '1.0' },
    { version: '1.01.0' }, { minHost: '1.10.0' }, { maxHost: '1.8.9' }]) {
    assert.throws(() => validate({ ...spec, ...edit }, [row]));
  }
});

test('安装清单与上架信息分离，禁止脚本和异常字段', () => {
  validateListing({ category: '评审', maintainer: null, license: null });
  assert.throws(() => validateListing({ category: '评审', maintainer: null, license: null, url: 'x' }));
  for (const edit of [{ license: 'MIT' }, { script: 'x.js' }, { channels: ['search'] },
    { channels: ['tasks','tasks'] }, { mapping: { id: 'ref', title: '__proto__' } }]) {
    assert.throws(() => validate({ ...spec, ...edit }, [row]));
  }
});

test('日期、重复编号、条数、未公开列', () => {
  for (const rows of [[], [row,row], [{ ...row, date: '2026-02-29' }], [{ ...row, extra: 'x' }],
    [{ ...row, date: '2026-12-20T10:00:00' }], Array.from({ length: 501 }, (_,ref) => ({...row, ref}))]) {
    assert.throws(() => validate(spec, rows));
  }
});

test('目录条目来自清单，摘要与实际文件一致', () => {
  const result = run(root, 'catalog');
  assert.equal(result.status, 0, result.stderr);
  const index = JSON.parse(result.stdout);
  assert.equal(index.previewOnly, true);
  assert.ok(index.entries.length > 0);
  for (const item of index.entries) {
    const bytes = readFileSync(join(root, item.path));
    assert.equal(item.id, JSON.parse(bytes).id);
    assert.equal(item.sha256, createHash('sha256').update(bytes).digest('hex'));
  }
});

test('在临时目录生成、校验并拒绝覆盖', t => {
  const dir = mkdtempSync(join(tmpdir(), 'meridian-public-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['scripts','schemas']) cpSync(join(root,sub), join(dir,sub), {recursive:true});
  mkdirSync(join(dir,'plugins'));
  const created = run(dir, 'init', 'ext-try', '测试');
  assert.equal(created.status, 0, created.stderr);
  assert.equal(run(dir, 'init', 'ext-try', '重复').status, 1);
  assert.equal(run(dir, 'init', 'ext-f/../x', '无效').status, 1);
  assert.equal(run(dir, 'check', 'ext-try').status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, 'plugins/ext-try/plugin.json'))).title, '测试');
});
