import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, exportDocument } from '../document-translator/index.mjs';

async function roundTrip(source, expected, result, format = 'md') {
  const file = new File([source], 'example.' + format);
  const doc = await analyze(file);
  assert.deepEqual(doc.segments.map(s => s.text), expected);
  const translations = new Map(doc.segments.map(s => [s.id, '译']));
  for (let i = 0; i < 2; i++) {
    const copy = await exportDocument(doc, translations);
    assert.equal(await copy.text(), result);
  }
  assert.equal(await file.text(), source);
}

test('keep balanced and escaped destination parentheses, optional titles, images and references', async () => {
  for (const dest of [
    'https://example.org/a_(part)/index',
    '/path(one(two))/more?query=1',
    './guide\\(v2\\)/a\\)b',
    '<folder/file with (spaces).md>',
    './index "page ) with (title)"',
    './index (title)',
    ' ./index_(v2) ',
  ]) {
    await roundTrip('[documentation](' + dest + ') next line', ['documentation','next line'],
      '[译](' + dest + ') 译');
    await roundTrip('![image](' + dest + ') next line', ['next line'], '![image](' + dest + ') 译');
  }
  await roundTrip('[read][Guide] now\n[Guide]: ./doc_(v2)', ['read','now'], '[译][Guide] 译\n[Guide]: ./doc_(v2)');
});

test('collapsed references retain their original key only when a definition exists', async () => {
  const defs = '\n\n[guide]: ./guide.md\n[More   info]: <my file.md> "Help"';
  await roundTrip('[Guide][] ![More info][]' + defs, ['Guide', 'More info'],
    '[译][Guide] ![译][More info]' + defs);
  await roundTrip('[Guide][]' + defs, ['Guide'], '[译][Guide]' + defs);
  await roundTrip('\\[Guide][] [Unknown][]' + defs, ['Guide', 'Unknown'], '\\[译][] [译][]' + defs);
  const raw = '[Guide][] [Guide][] [Guide]' + defs;
  const doc = await analyze(new File([raw], 'selection.md'));
  const copy = await exportDocument(doc, new Map([[doc.segments[1].id, '指南']]));
  assert.equal(await copy.text(), '[Guide][] [指南][Guide] [Guide]' + defs);
  await roundTrip('[Missing][] [Guide] []', ['Missing', 'Guide'], '[译][] [译] []');
  const fenced = '\n\n~~~\n[Missing]: ./not-a-link\n~~~\n    [Missing]: ./example.md';
  await roundTrip('[Missing][]' + fenced, ['Missing'], '[译][]' + fenced);
  await roundTrip('[Guide][]\n\n[Guide]:', ['Guide'], '[译][]\n\n[Guide]:');
  await roundTrip('[Guide][]\n\n[Guide]: ./unfinished(', ['Guide'], '[译][]\n\n[Guide]: ./unfinished(');
});

test('an incomplete link stops at the next word and cannot hide follow-up prose or links', async () => {
  for (const dest of ['docs_(v2)', './(help', '<missing', 'https://example.org/a_(part)/index']) {
    await roundTrip('[read](' + dest + ' more text [also](./other)', ['read','more text','also'],
      '[译](' + dest + ' 译 [译](./other)');
  }
  const spaces = ' '.repeat(40000);
  await roundTrip('[read](./index' + spaces + 'more', ['read','more'], '[译](./index' + spaces + '译');
});

test('bare URLs do not absorb Chinese prose, inline code stays outside the selected text', async () => {
  for (const format of ['txt','md']) {
    const url = 'https://example.org/a_(part)/index?item=1';
    await roundTrip('See ' + url + '，感谢阅读。', ['See','感谢阅读。'], '译 ' + url + '，译', format);
  }
  const code = '\x60\x60name \x60 code\x60\x60';
  await roundTrip('Use ' + code + ' here', ['Use','here'], '译 ' + code + ' 译');
  await roundTrip('|label|https://example.org|notes|', ['label','notes'], '|译|https://example.org|译|');
});
