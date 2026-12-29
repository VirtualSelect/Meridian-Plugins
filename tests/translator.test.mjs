import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate';
import { analyze, selectSegments, trialPages, exportDocument } from '../document-translator/index.mjs';

const source = (text, name = 'notes.txt') => new File([text], name);
const unpack = async file => unzipSync(new Uint8Array(await file.arrayBuffer()));

test('physical trial pages do not expand over scans, blanks or partial segment selections', async () => {
  const doc = await analyze(source('\fSecond page\fThird page\nThird more\fFourth page'));
  assert.deepEqual(trialPages(doc), [1, 2]);
  assert.deepEqual(trialPages(doc, { pages:'4,3,2,2' }), [2, 3]);
  assert.deepEqual(trialPages(doc, { pages:'4,1,2' }), [1, 2]);
  assert.deepEqual(trialPages(doc, { pages:'3' }), [3]);
  assert.throws(() => trialPages(doc, { pages:'1,5' }), /越界/);
  assert.deepEqual(selectSegments(doc, { parts:'2-3', pages:'2,3' }).map(r=>r.text), ['Third page', 'Third more']);
  assert.deepEqual(selectSegments(doc, { parts:'3', pages:'2' }), []);
  for (const parts of ['0','5','1-200','2-1','-2','2,3','2.2']) {
    assert.throws(() => selectSegments(doc,{parts}), /段号/);
  }
});

test('implicit trial starts at the chosen parts or section and counts intervening blank pages', async () => {
  const doc = await analyze(source('One\fTwo\fThree\fFour\fFive'));
  assert.deepEqual(trialPages(doc, { parts:'3-5' }), [3,4]);
  assert.deepEqual(trialPages(doc, { parts:'4' }), [4]);
  assert.deepEqual(trialPages(doc, { parts:'3-5', pages:'1,2,3,4' }), [1,2]);
  const section = await analyze(source('# First\fMore\f# Second\nSome\f\fLater\f# Third', 'trial.md'));
  assert.deepEqual(trialPages(section, { section:'Second' }), [3,4]);
  assert.deepEqual(trialPages(section, { section:'Second', parts:'5' }), [5]);
  assert.deepEqual(trialPages(section, { section:'Second', parts:'1' }), []);
  assert.deepEqual(trialPages(section, { section:'Second', pages:'6,4,5' }), [4,5]);
});

test('HTM uses the same static HTML mapper and export extension as HTML', async t => {
  // Simulate only the text-node input here. Real markup is covered in the browser.
  const previous = globalThis.document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  globalThis.document = { implementation: { createHTMLDocument: () => ({
    createElement: () => ({ content: { querySelectorAll: () => [], childNodes: [] },
      set innerHTML(text) { this.content.childNodes = [{ nodeType:3, data:text }]; } }),
  }) } };
  const doc = await analyze(source('Hello', 'memo.HTM'));
  assert.equal(doc.format, 'html');
  assert.equal(doc.segments[0].text, 'Hello');
  const out = await exportDocument(doc, new Map([[doc.segments[0].id,'你好']]));
  assert.equal(out.name, 'memo-translated.html');
  assert.match(await out.text(), /<p>你好<\/p>/);
});

test('select sections, preserve fenced and inline code, links, markup and missing text', async () => {
  const text = '# Main\r\nRead [this](https://example.test/a) and \x60x=2\x60.\r\n~~~\r\nsecret()\r\n~~~\r\n## More\r\nKeep\r\n';
  const file = source(text, 'notes.md');
  const doc = await analyze(file);
  const main = selectSegments(doc, { section: 'Main' });
  assert.deepEqual(main.map(x => x.text), ['Main', 'Read', 'this', 'and']);
  assert.equal(new Set(doc.segments.map(s => s.id)).size, doc.segments.length);
  assert.deepEqual((await analyze(file)).segments, doc.segments);
  const values = new Map([[main[2].id, '这里'], ['unknown', 'not in source']]);
  const translated = await exportDocument(doc, values);
  assert.equal(await translated.text(), text.replace('this', '这里'));
  assert.match(translated.warnings.join(' '), /未译/);
  assert.equal(await file.text(), text);
  const zipped = await unpack(await exportDocument(doc, values, { format: 'zip' }));
  assert.equal(strFromU8(zipped['original/notes.md']), text);
  assert.equal(strFromU8(zipped['translated/notes-translated.md']), await translated.text());
});

test('repeated Markdown headings are distinct even when adjacent or split by inline markup', async () => {
  const text = '# A\n## Summary\nPublic\n# B\n## Summary\n## Summary\nInternal\n## End\nDone';
  const file = source(text, 'report.md');
  const doc = await analyze(file);
  const [, first, , , second, third] = doc.segments;
  assert.throws(() => selectSegments(doc, { section:'Summary' }), /重名/);
  assert.throws(() => selectSegments(doc, { section:'Summary', parts:'2-3' }), /重名/);
  assert.equal(first.section, 'Summary');
  assert.equal(first.sectionLabel, 'Summary · 第 2 段');
  assert.equal(new Set([first.sectionKey,second.sectionKey,third.sectionKey]).size, 3);
  assert.deepEqual(selectSegments(doc, { section:first.sectionKey }).map(s=>s.text), ['Summary','Public']);
  assert.deepEqual(selectSegments(doc, { section:second.sectionKey }).map(s=>s.text), ['Summary']);
  assert.deepEqual(selectSegments(doc, { section:third.sectionKey }).map(s=>s.text), ['Summary','Internal']);
  assert.deepEqual(selectSegments(doc, { section:'End' }).map(s=>s.text), ['End','Done']);
  assert.equal(doc.segments.at(-1).sectionKey, undefined);
  assert.deepEqual((await analyze(file)).segments, doc.segments);
  const copy = await exportDocument(doc, new Map([[doc.segments[2].id,'公开']]));
  assert.equal(await copy.text(), text.replace('Public','公开'));
  assert.equal(await file.text(), text);
  const split = await analyze(source('# Read [more](url)\nOne\n# Read [more](url)\nTwo', 'split.md'));
  const selected = selectSegments(split, { section:split.segments[0].sectionKey });
  assert.deepEqual(selected.map(s=>s.text), ['Read','more','One']);
  assert.ok(selected.every(s=>s.sectionKey === selected[0].sectionKey));
});

test('generated section keys and labels never take over literal user headings', async () => {
  const start = '# Summary\nOne\n# Summary\nTwo';
  const [first] = (await analyze(source(start, 'a.md'))).segments;
  const doc = await analyze(source(start + '\n# ' + first.sectionKey + '\nKey\n# ' + first.sectionLabel + '\nLabel', 'b.md'));
  const [repeated] = doc.segments;
  assert.notEqual(repeated.sectionKey, first.sectionKey);
  assert.notEqual(repeated.sectionLabel, first.sectionLabel);
  assert.deepEqual(selectSegments(doc, { section:first.sectionKey }).map(s=>s.text), [first.sectionKey,'Key']);
  assert.deepEqual(selectSegments(doc, { section:first.sectionLabel }).map(s=>s.text), [first.sectionLabel,'Label']);
  assert.deepEqual(selectSegments(doc, { section:repeated.sectionKey }).map(s=>s.text), ['Summary','One']);
});

test('plain text, page ranges, bilingual reflow and repeated exports without engine calls', async () => {
  const doc = await analyze(source('Hello\n世界\fBonjour'));
  assert.equal(doc.pageCount, 2);
  assert.deepEqual(selectSegments(doc, { pages: '2' }).map(s => s.text), ['Bonjour']);
  assert.throws(() => selectSegments(doc, { pages: '0-2' }), /越界/);
  const values = new Map([[doc.segments[0].id, '您好']]);
  const paired = await exportDocument(doc, values, { layout: 'stacked' });
  assert.equal(await paired.text(), 'Hello\n您好\n\n世界\n世界\n\nBonjour\nBonjour');
  const word = await unpack(await exportDocument(doc, values, { format: 'docx', layout: 'parallel' }));
  assert.match(strFromU8(word['word/document.xml']), /<w:tbl>.*Hello.*您好.*<\/w:tbl>/s);
  const sheet = await unpack(await exportDocument(doc, values, { format: 'xlsx', layout: 'parallel' }));
  assert.match(strFromU8(sheet['xl/worksheets/sheet1.xml']), /Hello.*您好/s);
  await assert.rejects(exportDocument(doc, values, { format: 'xlsx', layout: 'sheets' }), /分表/);
});

test('a receiving device can export its authorized rows as TXT without claiming to hold the original', async () => {
  const doc = {
    name: '接续选段.txt', format: 'txt', warnings: ['仅收到获准的选段。'],
    segments: ['First', 'Second', 'Third'].map((text, i) => ({ id: 'row-' + i, text, page: 1 })),
  };
  const values = new Map([['row-0', '第一段'], ['row-2', '第三段'], ['other', '未授权']]);
  const result = await exportDocument(doc, values, { format: 'txt', layout: 'target' });
  assert.equal(await result.text(), '第一段\nSecond\n第三段');
  assert.equal(result.type, 'text/plain');
  assert.match(result.warnings.join(' '), /仅收到获准的选段.*1 段未译/);
  for (const format of ['original', 'zip']) {
    for (const layout of ['target', 'parallel', 'stacked'])
      await assert.rejects(exportDocument(doc, values, { format, layout }), /原件/);
  }
  const local = await analyze(source('First\r\nSecond\fThird'));
  const copy = await exportDocument(local, new Map([[local.segments[0].id, '第一段']]), { format: 'txt' });
  assert.equal(await copy.text(), '第一段\r\nSecond\fThird');
});

test('reflowed Word paragraphs preserve literal reviewed and untranslated text without Markdown interpretation', async () => {
  const original = 'Heading\n# AutoRenew = false';
  const doc = await analyze(source(original));
  const reviewed = '# 1234 工单\r\n  code <x> & y  \n| a | b |\n| --- | --- |';
  const values = new Map([[doc.segments[0].id, reviewed]]);
  const lines = ['# 1234 工单', '  code &lt;x&gt; &amp; y  ', '| a | b |', '| --- | --- |'];
  for (const layout of ['target', 'stacked']) {
    const word = await unpack(await exportDocument(doc, values, { format: 'docx', layout }));
    const xml = strFromU8(word['word/document.xml']);
    assert.doesNotMatch(xml, /<w:tbl>|Heading[1-6]/);
    const paragraphs = [...xml.matchAll(/<w:t xml:space="preserve">(.*?)<\/w:t>/g)].map(m => m[1]);
    const comment = '# AutoRenew = false';
    assert.deepEqual(paragraphs, layout === 'target' ? [...lines, comment] :
      ['Heading', ...lines, '', comment, comment]);
  }
  assert.equal(await doc.source.text(), original);
});

test('parallel TXT preserves one reversible pair per line for long, multiline and revised cells', async () => {
  const a = 'A longer line. '.repeat(500) + 'alpha\r\nbeta';
  const b = 'tab\tinside\\n\\r\\t\\u2028\u0085next\u2028line\u2029end\\';
  const raw = 'description,notes\r\n"' + a + '","' + b + '"\r\nlast,end';
  const file = source(raw, 'multiline.csv');
  const doc = await analyze(file);
  assert.equal(doc.segments.length, 6);
  const values = new Map([['csv.A2', '初译'], ['csv.B2', '甲\\\t乙\n丙\r丁\u0085戊\u2028己\u2029庚']]);
  const parallel = async () => (await exportDocument(doc, values, { format:'txt', layout:'parallel' })).text();
  const initial = await parallel();
  values.set('csv.A2', '重译\r\n手工校对\\n');
  const result = await parallel();
  assert.equal(result.split('\n').length, doc.segments.length);
  assert.doesNotMatch(result, /[\r\v\f\u0085\u2028\u2029]/);
  const decode = s => s.replace(/\\(\\|r|n|t|u[0-9a-f]{4})/g, (_, token) =>
    token.startsWith('u') ? String.fromCharCode(parseInt(token.slice(1), 16)) : { '\\':'\\', r:'\r', n:'\n', t:'\t' }[token]);
  const pairs = doc.segments.map(s => [s.text, values.get(s.id) ?? s.text]);
  assert.deepEqual(result.split('\n').map(line => line.split('\t').map(decode)), pairs);
  assert.match(initial, /初译/);
  assert.doesNotMatch(result, /初译/);
  const text = async layout => (await exportDocument(doc, values, { format:'txt', layout })).text();
  assert.equal(await text('target'), pairs.map(row => row[1]).join('\n'));
  assert.equal(await text('stacked'), pairs.map(row => row.join('\n')).join('\n\n'));
  const sheet = await unpack(await exportDocument(doc, values, { format:'xlsx', layout:'parallel' }));
  const xml = strFromU8(sheet['xl/worksheets/sheet1.xml']);
  assert.equal(xml.match(/<row>/g).length, pairs.length + 1);
  assert.ok(xml.includes(a) && xml.includes(b) && xml.includes(values.get('csv.A2')));
  const original = await exportDocument(doc, values);
  assert.ok((await original.text()).includes(values.get('csv.A2')));
  assert.equal(await parallel(), result);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), strToU8(raw));
});

test('CSV selection by row, column and sheet, formulas are not evaluated or translated', async () => {
  const doc = await analyze(source('name,team,region\nAlice,Sales,China\nBob,=A2,Europe', 'list.csv'));
  const select = range => selectSegments(doc, { sheet: 'CSV', range }).map(s => s.cell);
  assert.deepEqual(select('B'), ['B1', 'B2']);
  assert.deepEqual(select('b2:c3'), ['B2', 'C2', 'C3']);
  assert.deepEqual(select('C:C'), ['C1', 'C2', 'C3']);
  assert.deepEqual(select('A2'), ['A2']);
  for (const range of ['A0', 'XFE:A', 'A:A1', 'B:A', 'B3:B2', 'A::C']) assert.throws(() => select(range));
  const result = await exportDocument(doc, new Map([['csv.A2', '=1+1']]));
  assert.match(await result.text(), /'=1\+1/);
  assert.match(await result.text(), /'=A2/);
});

test('reject invalid files, unapproved OCR, unknown asset roots, cancellation and malformed translations', async () => {
  await assert.rejects(analyze(source('x', 'file.docm')), /受支持/);
  await assert.rejects(analyze(source('abc\0d')), /UTF-8/);
  await assert.rejects(analyze(source(new Uint8Array([255, 255]))), /UTF-8/);
  await assert.rejects(analyze(source('x', 'image.png'), { ocr: 'true' }), /识别/);
  await assert.rejects(analyze(source('x', 'image.jpg'), { ocr: true, assetRoot: 'https://example.test/' }), /未授权/);
  const archive = zipSync({ 'word/document.xml': strToU8('<x/>'), 'word/vbaProject.bin': strToU8('x'),
    '[Content_Types].xml': strToU8('<x/>') });
  await assert.rejects(analyze(source(archive, 'sample.docx')), /活动内容/);
  const signal = AbortSignal.abort();
  await assert.rejects(analyze(source('input'), {}, signal), { name: 'AbortError' });
  const doc = await analyze(source('input'));
  await assert.rejects(exportDocument(doc, new Map(), {}, signal), { name: 'AbortError' });
  await assert.rejects(exportDocument(doc, new Map([['l1.0', 'a\0b']])), /控制字符/);
  await assert.rejects(exportDocument({ ...doc, source: source('changed') }, new Map([['l1.0', '译文']])), /版本不一致/);
  await assert.rejects(exportDocument({ ...doc, source: source('') }, new Map()), /版本不一致/);
  await assert.rejects(analyze(source('x'.repeat(65537))), /单段/);
});
