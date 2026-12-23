import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { zipSync, strToU8, strFromU8 } from 'fflate';
import { arrange, pages } from '../pdf-tools/index.mjs';
import { readPackage } from '../document-converter/archive.mjs';
import { officePackage, convert } from '../document-converter/index.mjs';
import { messages } from '../document-ai/index.mjs';
import { officePDF } from '../document-converter/office.mjs';

test('ordered PDF pages, merge, rotate, split, limits and cancellation', async () => {
  const doc = await PDFDocument.create();
  for (const width of [200, 300, 400]) doc.addPage([width, 400]);
  const file = new File([await doc.save()], 'a.pdf');
  const [merged] = await arrange([file, file], { range: '3,1', rotate: '90' }, () => {});
  const read = await PDFDocument.load(await merged.arrayBuffer());
  assert.deepEqual(
    read.getPages().map((p) => p.getWidth()),
    [400, 200, 400, 200],
  );
  assert.equal(read.getPage(0).getRotation().angle, 90);
  assert.equal((await arrange([file], { range: '1-2', split: true }, () => {})).length, 2);
  for (const range of ['4', '0-3', '-1', '2-1', '3,,1']) assert.throws(() => pages(range, 3));
  await assert.rejects(
    arrange([file], {}, () => {
      throw Error('cancel');
    }),
    /cancel/,
  );
  doc.getForm().createTextField('name');
  await assert.rejects(
    arrange([new File([await doc.save()], 'form.pdf')], {}, () => {}),
    /表单/,
  );
});

test('text, escaped XML, leading zeroes, CSV quotes and large numeric strings', async () => {
  const word = officePackage('# 中文\n<&>');
  const parts = readPackage(new Uint8Array(await word.arrayBuffer()), 'docx');
  assert.match(strFromU8(parts.get('word/document.xml')), /中文.*&lt;&amp;&gt;/);
  const csv = new File(['001,"a,b",9999999999999999999\n002,=2+2,12'], 'a.csv');
  const table = await convert(csv, 'import-table', { format: 'xlsx' }, () => {});
  const sheet = readPackage(new Uint8Array(await table.arrayBuffer()), 'xlsx');
  const data = strFromU8(sheet.get('xl/worksheets/sheet1.xml'));
  assert.match(data, /001.*a,b.*9999999999999999999/);
  assert(!data.includes('<f>'));
  const json = await convert(csv, 'import-table', { format: 'json' }, () => {});
  assert.equal(JSON.parse(await json.text())[0][0], '001');
});

test('invalid packages and active resources fail before starting an engine', async () => {
  const bad = zipSync({
    'word/document.xml': strToU8('word'),
    '[Content_Types].xml': strToU8('types'),
    'word/_rels/document.xml.rels': strToU8('<Relationship TargetMode="External"/>'),
  });
  assert.throws(() => readPackage(bad, 'docx'));
  await assert.rejects(officePDF('/not/a/runner', bad, 'docx', new AbortController().signal), /文档包/);
  await assert.rejects(officePDF('', bad, 'docx', new AbortController().signal), /未配置/);
});

test('AI prompts include only the authorized selection and revision when requested', () => {
  const input = messages('summarize-selection', 'hello', 'excluded');
  assert.equal(input.length, 2);
  assert.deepEqual(JSON.parse(input[1].content), { text: 'hello' });
  assert.throws(() => messages('compare-revisions', 'a', ''));
  assert.throws(() => messages('other', 'a'));
  assert.throws(() => messages('polish', 'a'.repeat(32001)));
});

test('saved notes export headings, lists and table cells without requesting external resources', async () => {
  const note = {
    title: '计划',
    richText: JSON.stringify({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '任务' }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '检查' }] }] },
          ],
        },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'text', text: '时间' }] }] },
          ],
        },
      ],
    }),
  };
  const file = new File(['原文'], '计划.md');
  file.note = note;
  const out = await convert(file, 'export-note', { format: 'md' }, () => {});
  assert.match(await out.text(), /# 计划\n\n## 任务\n- 检查\n\| 时间 \|/);
  file.note = {
    richText: JSON.stringify({
      type: 'doc',
      content: [{ type: 'image', attrs: { src: 'https://example.invalid/a.jpg' } }],
    }),
  };
  await assert.rejects(
    convert(file, 'export-note', { format: 'md' }, () => {}),
    /外部图片/,
  );
});
