import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('offline release uses the reviewed commit and cannot undo an earlier withdrawal', t => {
  const temp = mkdtempSync(join(tmpdir(), 'catalog-publisher-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'repo');
  mkdirSync(join(root, 'catalog'), { recursive: true });
  for (const name of ['scripts', 'schemas']) {
    cpSync(join(import.meta.dirname, '..', name), join(root, name), { recursive: true });
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const file = join(temp, 'test.pem');
  writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(root, 'catalog/trust.pub'), publicKey.export({ type: 'spki', format: 'pem' }));
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.test',
    '-c','commit.gpgsign=false',...args], { cwd: root, encoding: 'utf8' });
  const commit = () => { git('add','.'); git('commit','-qm','test release'); };
  const run = (command, ...args) => {
    const script = ['init','catalog'].includes(command) ? 'scripts/plugin.mjs' : 'scripts/release.mjs';
    return spawnSync(process.execPath, [script, command,...args], { cwd: root, encoding: 'utf8' });
  };
  const approvals = join(root, 'catalog/approved.json');
  mkdirSync(join(root, 'plugins'));
  assert.equal(run('init', 'ext-review', '测试').status, 0);
  writeFileSync(join(root, 'plugins/ext-review/listing.json'),
    JSON.stringify({ maintainer: 'Example', category: '示例', license: 'MIT' }));
  const { id, version, sha256 } = JSON.parse(run('catalog').stdout).entries[0];
  const entry = { id, version, sha256, changes: 'example', source: 'community' };
  const selection = { plugins: [entry], revoked: [] };
  const saved = { id: 'ext-retired-fixture', version: '0.1.0', reason: 'withdrawn' };
  selection.revoked.push(saved);
  writeFileSync(approvals, JSON.stringify(selection));
  git('init','-q');
  commit();
  const release = run('sign', file);
  assert.equal(release.status, 0, release.stderr);
  assert.equal(run('verify').status, 0);
  const path = join(root, 'catalog/v1.json');
  const issued = JSON.parse(readFileSync(path));
  assert.equal(issued.signed.commit, git('rev-parse','HEAD').trim());
  assert.equal(issued.signed.sequence, 1);
  assert.equal(issued.signed.entries[0].sha256, entry.sha256);
  selection.revoked.pop();
  writeFileSync(approvals, JSON.stringify(selection));
  commit();
  assert.match(run('sign',file).stderr, /撤销/);
  issued.signed.sequence++;
  writeFileSync(path, JSON.stringify(issued));
  assert.notEqual(run('verify').status, 0);
});
