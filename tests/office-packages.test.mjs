import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { pack } from '../scripts/package-office.mjs';
import { textRows } from '../document-converter/rebuild.mjs';
import { officePackage } from '../document-converter/index.mjs';
import { unzipSync, strFromU8 } from 'fflate';
import { arrange } from '../pdf-tools/index.mjs';
import { PDFDocument } from 'pdf-lib';
test('each independently signed office payload binds id, version, ABI and content', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  for (const id of ['image-tools', 'pdf-tools', 'ocr', 'document-ai', 'document-converter']) {
    const { body, signature } = JSON.parse(await pack(id, '1.2.3', privateKey));
    const signed = Buffer.from(signature, 'base64');
    assert(verify(null, Buffer.from(body), publicKey, signed));
    assert(!verify(null, Buffer.from(body + ' '), publicKey, signed));
    const data = JSON.parse(body);
    assert.equal(data.id, id);
    assert.equal(data.version, '1.2.3');
    assert.equal(data.abi, 1);
    if (id === 'document-ai') assert.equal(Object.keys(data.payload).length, 5);
    else assert.match(data.payload, / as run[},]/);
  }
  await assert.rejects(pack('../x', '0.0.1', privateKey));
});
test('PDF text columns, Word tables and XML escaping', async () => {
  const token = (str, x, y) => ({ str, width: 10, height: 10, transform: [1, 0, 0, 1, x, y] });
  assert.deepEqual(
    textRows([token('02', 80, 4), token('名', 1, 5), token('称', 11, 5), token('B', 1, 26)], {
      convertToViewportPoint: (x, y) => [x, y],
    }),
    [['名称', '02'], ['B']],
  );
  const file = officePackage('# Title\n| key | value |\n| --- | --- |\n| A&B | 001 |');
  const xml = strFromU8(unzipSync(new Uint8Array(await file.arrayBuffer()))['word/document.xml']);
  assert.match(xml, /Heading1/);
  assert.match(xml, /<w:tbl>.*A&amp;B.*001.*<\/w:tbl>/);
});
test('merge with per-file ranges and reject ambiguous ranges', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([120, 300]);
  doc.addPage([180, 300]);
  const f = new File([await doc.save()], 'file.pdf');
  const [blob] = await arrange([f, f], { range: '2;1' }, () => {});
  assert.deepEqual(
    (await PDFDocument.load(await blob.arrayBuffer())).getPages().map((p) => p.getWidth()),
    [180, 120],
  );
  await assert.rejects(arrange([f, f], { range: '2;1;2' }, () => {}));
});

test('PDF table columns stay aligned across empty cells and CJK fragments', () => {
  const token = (str, x, y) => ({ str, width: 10, height: 10, transform: [10, 0, 0, 10, x, y] });
  const rows = textRows(
    [
      token('名称', 10, 20),
      token('数量', 100, 20),
      token('金额', 200, 20),
      token('⽉', 10, 40),
      token('报', 20, 40),
      token('001', 200, 40),
      token('7', 100, 60),
      token('18.00', 200, 60),
    ],
    { convertToViewportPoint: (x, y) => [x, y] },
  );
  assert.deepEqual(rows[1], ['月报', '', '001']);
  assert.deepEqual(rows[2], ['', '7', '18.00']);
});
test('editable Word pages retain the image layer, tab positions, font and page geometry', async () => {
  const image = {
    id: 1,
    name: 'media/page-1.png',
    fullPage: true,
    width: 520,
    height: 660,
    bytes: new Uint8Array([1, 2, 3]),
  };
  const run = { size: 12, family: 'Arial', bold: true, color: '174778', text: 'A&B' };
  const lines = [
    {
      y: 45,
      size: 12,
      cells: [
        { x: 30, runs: [run] },
        { x: 280, runs: [{ ...run, text: '001' }] },
      ],
    },
  ];
  const result = officePackage(
    [
      { ...image, image, lines },
      { width: 700, height: 420, lines: [] },
    ],
    false,
    new Map([[1, image]]),
  );
  const entries = unzipSync(new Uint8Array(await result.arrayBuffer()));
  const xml = strFromU8(entries['word/document.xml']);
  assert.deepEqual(entries['word/media/page-1.png'], image.bytes);
  assert.match(strFromU8(entries['word/_rels/document.xml.rels']), /Id="img1".*media\/page-1.png/);
  assert.match(
    xml,
    /wp:anchor.*behindDoc="1".*relativeFrom="page".*cx="6604000" cy="8382000".*r:embed="img1"/,
  );
  assert.match(xml, /w:pos="5600".*w:b\/.*174778.*A&amp;B.*<w:tab\/>.*001/);
  assert.match(
    xml,
    /w:w="10400" w:h="13200" w:orient="portrait".*w:w="14000" w:h="8400" w:orient="landscape"/,
  );
});
