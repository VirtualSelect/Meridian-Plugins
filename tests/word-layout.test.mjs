import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { officePackage } from '../document-converter/index.mjs';
import { extractGrids } from '../document-converter/grid.mjs';

async function word(pages, images = new Map()) {
  const bytes = await officePackage(pages, false, images).arrayBuffer();
  return strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']);
}
test('image-only and fallback pages are normal inline pictures in separate sections', async () => {
  const pictures = new Map();
  const pages = [
    { width: 520, height: 660 },
    { width: 700, height: 420 },
  ].map((size, index) => {
    const id = index + 1;
    const image = {
      id,
      ...size,
      name: 'media/page-' + id + '.png',
      bytes: new Uint8Array([1, 2]),
      fullPage: true,
    };
    pictures.set(id, image);
    return { ...size, lines: [], image };
  });
  const xml = await word(pages, pictures);
  assert.equal(xml.match(/<wp:inline\b/g)?.length, 2);
  assert.equal(xml.match(/<w:sectPr>/g)?.length, 2);
  assert.doesNotMatch(xml, /wp:anchor|behindDoc|lineRule="exact"/);
  assert.match(xml, /embed="img1".*embed="img2"/);
});
function fixture() {
  const w = 310,
    h = 150,
    pixels = new Uint32Array(w * h).fill(0xffffffff);
  const paint = (x, y, color) => (pixels[y * w + x] = color);
  const line = 0xffaa8833;
  for (let y = 15; y < 53; y++) for (let x = 10; x <= 290; x++) paint(x, y, 0xfff5e6d7);
  for (let y = 15; y <= 129; y++) for (const x of [10, 100, 190, 290]) paint(x, y, line);
  for (let x = 10; x <= 290; x++) for (const y of [15, 53, 91, 129]) paint(x, y, line);
  const cell = (x, text) => ({
    x,
    end: x + 30,
    runs: [{ text, size: 11, family: 'Arial', color: '000000' }],
  });
  const lines = [
    { y: 41, cells: [cell(16, 'Item'), cell(106, 'Count'), cell(196, 'Amount')] },
    { y: 79, cells: [cell(16, 'Apple'), cell(196, '22.50')] },
    { y: 117, cells: [cell(16, 'Pear'), cell(106, '8'), cell(196, '34.90')] },
  ];
  return { paint, lines, detect: () => extractGrids(pixels, w, h, 1, lines) };
}
test('recreate a real ruled table with shading, border color, cell widths and empty cells', async () => {
  const [grid] = fixture().detect();
  assert.deepEqual(grid.xs, [10, 100, 190, 290]);
  assert.equal(grid.cells[1][1].lines.length, 0);
  const xml = await word([{ width: 310, height: 150, lines: [{ grid, y: grid.top }] }]);
  assert.equal(xml.match(/<w:tr>/g)?.length, 3);
  assert.equal(xml.match(/<w:tc>/g)?.length, 9);
  assert.match(xml, /w:insideV[^>]*w:color="3388aa"/i);
  assert.match(xml, /w:fill="d7e6f5".*Item.*Count.*Amount/i);
  assert.match(xml, /Apple.*<w:p\/><\/w:tc><w:tc>.*22\.50/);
});
test('never erase a cell picture or infer a grid from aligned text alone', () => {
  const { paint, detect } = fixture();
  paint(50, 65, 0xff0000ff);
  assert.deepEqual(detect(), []);
  const { lines } = fixture();
  assert.deepEqual(extractGrids(new Uint32Array(310 * 150).fill(0xffffffff), 310, 150, 1, lines), []);
});
