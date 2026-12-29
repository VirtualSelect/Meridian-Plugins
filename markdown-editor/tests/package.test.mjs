import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import { mockHost } from '../../web-sdk/mock-host.js';
import { buildPackage, catalog, verifyPackage, verified } from '../../scripts/web-package.mjs';

globalThis.MeridianWeb = mockHost();
const { storage, files } = await import('../../web-sdk/client.js');
const { documentState, decode, encode } = await import('../src/file-system.js');
const { flushDraft } = await import('../src/drafts.js');

test('SDK storage: draft CAS, conflicting window, intentional discard', async () => {
  const doc = documentState('文档.md', { text: '第一行', dirty: true });
  await flushDraft(doc);
  const old = await storage.get(doc.id);
  doc.text += '。';
  doc.version++;
  await flushDraft(doc);
  assert.equal((await storage.get(doc.id)).text, doc.text);
  await assert.rejects(storage.set(old, old.token), /conflict/);
  await flushDraft(doc, true);
  assert.equal((await storage.list()).length, 0);
  await assert.rejects(files.open(), /Unsupported/);
});

test('Markdown preserves UTF-8 BOM, line endings and YAML headers', () => {
  const input = new TextEncoder().encode('\uFEFF---\r\ntitle: 桌面\r\n---\r\n# 标题\r\n');
  const doc = decode(input);
  assert.deepEqual(encode(doc), input);
  assert.throws(() => decode(new Uint8Array([255,0])));
});

test('real editor package and channel round trip offline with an ephemeral key', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const { bytes, entry } = await buildPackage(join(import.meta.dirname, '..'), privateKey);
  assert.equal(verifyPackage(bytes, publicKey).id,'markdown-editor');
  const first = verified(catalog([entry], privateKey), publicKey);
  assert.equal(first.entries[0].sha256, entry.sha256);
  assert.throws(() => catalog([entry], privateKey, first), /Version/);
  assert.throws(() => verifyPackage(Buffer.concat([bytes, Buffer.alloc(1)]), publicKey));
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => verifyPackage(bytes, publicKey));
});
