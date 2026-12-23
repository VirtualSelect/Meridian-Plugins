import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { directory } from '../storage/directory.mjs';
import { createSession } from '../engine/session.mjs';
import { fixture } from './fixture.mjs';

test('100 hosts inherit group credentials, persist offline and redact secrets and local trust', async () => {
  const vault = new Map();
  vault.transaction = (f) => f();
  const password = randomUUID();
  const prompt = async () => [password];
  const data = directory(vault, prompt);
  const credential = await data.save({ kind: 'credential', name: 'test', method: 'password' });
  const group = await data.save({ kind: 'group', name: 'Test', username: 'tester', credential });
  const nested = await data.save({ kind: 'group', name: 'Child', group });
  await assert.rejects(data.save({ kind: 'group', name: 'cycle', id: group, group: nested }));
  for (let i = 0; i < 100; i++) await data.save({ kind: 'host', group: nested, host: 'host-' + i, name: String(i) });
  const restored = directory(vault, prompt);
  const hosts = restored.snapshot().filter((row) => row.kind === 'host');
  assert.equal(hosts.length, 100);
  assert(hosts.every((row) => row.effective.credential === credential && row.effective.username === 'tester'));
  assert.throws(() => data.remove(credential), /解除关联/);
  assert(!JSON.stringify(restored.records()).includes(password));
  await restored.save({ ...restored.records()[credential], sync: true });
  assert.equal(restored.records()[credential].password, password);
  assert(!JSON.stringify(restored.snapshot()).includes(password));
  await restored.save({ ...restored.records()[credential], sync: false });
  assert.equal(restored.connection(hosts[0].id).password, password);
  assert(!JSON.stringify(restored.records()).includes(password));
  await restored.trust(restored.connection(hosts[0].id), 'first');
  const sensitive = directory(vault, async (kind) => {
    assert.equal(kind, 'changed');
    throw Error('cancel');
  });
  await assert.rejects(sensitive.trust(restored.connection(hosts[0].id), 'different'), /cancel/);
});

test(
  'five independent PTYs, encrypted key login, interactive UTF-8, SFTP byte integrity, collision, cancellation and trust failure',
  { timeout: 35000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'meridian-terminal-'));
    const server = await fixture();
    t.after(async () => {
      server.close();
      await rm(root, { recursive: true, force: true });
    });
    const key = join(root, 'fixture.pem');
    await writeFile(key, server.identity.private);
    const allow = async (value) => value.startsWith('SHA256:');
    const outputs = Array(5).fill('');
    const sessions = await Promise.all(
      outputs.map((_, i) =>
        createSession(
          i === 0 ? { ...server.config, path: key, passphrase: server.config.password } : server.config,
          allow,
          (event) => {
            if (event.data) outputs[i] += event.data.toString();
          },
          () => {}
        )
      )
    );
    t.after(() => Promise.all(sessions.map((session) => session.close())));
    for (const [i, session] of sessions.entries()) {
      await session.command({ action: 'resize', rows: 24, cols: 90 });
      await session.command({ action: 'input', data: '中文-' + i });
    }
    const command = (body) => sessions[0].command(body);
    const file = { name: '示例.txt', path: '/', size: 512 * 1024, transfer: randomUUID() };
    const bytes = randomBytes(file.size);
    await command({ ...file, action: 'upload' });
    for (let start = 0; start < file.size; start += 65536) {
      await command({ ...file, action: 'uploadPart', chunk: bytes.subarray(start, start + 65536) });
    }
    await command({ ...file, action: 'finishUpload' });
    assert(server.entries.get('/' + file.name).equals(bytes));
    await assert.rejects(command({ ...file, action: 'upload' }), /已存在/);
    assert.equal((await command({ action: 'listFiles', path: '/' })).files[0].name, file.name);
    const destination = join(root, 'copy.txt');
    await command({ ...file, action: 'download', destination });
    assert((await readFile(destination)).equals(bytes));
    await command({ ...file, name: 'cancel', action: 'upload' });
    await command({ ...file, action: 'cancelTransfer' });
    assert.equal(server.entries.size, 1);
    for (let i = 0; i < 20 && outputs.some((s, i) => !s.includes('中文-' + i)); i++) await delay(25);
    outputs.forEach((text, index) => assert(text.endsWith('中文-' + index) && text.includes('\x1b[32m')));
    await assert.rejects(
      createSession(
        server.config,
        async () => false,
        () => {},
        () => {},
        true
      ),
      /指纹/
    );
    await assert.rejects(
      createSession(
        { ...server.config, password: 'invalid' },
        allow,
        () => {},
        () => {},
        true
      ),
      /验证失败/
    );
  }
);
