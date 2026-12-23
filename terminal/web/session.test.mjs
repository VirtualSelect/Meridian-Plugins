import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fixture } from '../tests/fixture.mjs';
import { createSession } from './engine/session.mjs';

test('web SSH uses submitted key bytes and streams SFTP without workstation paths', { timeout: 15000 }, async t => {
  const server = await fixture();
  t.after(() => server.close());
  const config = { ...server.config, password: undefined, privateKey: server.identity.private, passphrase: server.config.password };
  const signal = new AbortController().signal;
  const session = await createSession(config, async value => value.startsWith('SHA256:'), () => {}, () => {}, false, signal);
  try {
    const bytes = Buffer.from('中文测试\n');
    const file = { transfer: randomUUID(), name: '测试.txt', path: '/', size: bytes.length };
    const send = (action, extra, response) => session.command({ ...file, action, ...extra }, response);
    await send('upload');
    await send('uploadPart', { chunk: bytes });
    await send('finishUpload');
    assert.deepEqual(server.entries.get('/测试.txt'), bytes);
    await assert.rejects(send('upload'), /已存在/);
    const chunks = [];
    const response = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } });
    response.writeHead = (code, headers) => {
      assert.equal(code, 200);
      assert.equal(headers['Content-Length'], bytes.length);
    };
    await send('download', {}, response);
    assert.deepEqual(Buffer.concat(chunks), bytes);
    await send('upload', { name: 'cancel.txt' });
    await send('cancelTransfer');
    assert.deepEqual([...server.entries.keys()], ['/测试.txt']);
  } finally {
    await session.close();
  }
  await assert.rejects(createSession(config, async () => false, () => {}, () => {}, false, signal), /主机指纹/);
});
