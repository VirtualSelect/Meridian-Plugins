import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PDFDocument, rgb } from 'pdf-lib';
import { readPackage } from '../document-converter/archive.mjs';

const python = process.env.MERIDIAN_OFFICE_PYTHON;
test(
  'local PDF engine preserves merges and math, exports literal cell text and rejects bad ranges',
  { skip: !python },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'office-advanced-test-'));
    try {
      for (const name of ['advanced.py', 'requirements.txt'])
        await copyFile(new URL('../document-converter/' + name, import.meta.url), join(dir, name));
      const doc = await PDFDocument.create();
      const page = doc.addPage([480, 600]);
      const line = (x, y, a, b) => page.drawLine({ start: { x, y }, end: { x: a, y: b }, thickness: 1 });
      page.drawRectangle({ x: 40, y: 360, width: 360, height: 40, color: rgb(0.8, 0.9, 1) });
      for (const y of [280, 320, 360, 400]) line(40, y, 400, y);
      for (const x of [40, 160, 400]) line(x, 280, x, 400);
      line(280, 280, 280, 360);
      const text = (s, x, y) => page.drawText(s, { x, y, size: 12 });
      page.drawRectangle({ x: 40, y: 490, width: 100, height: 6, color: rgb(0, 0.7, 0.4) });
      text('Totals', 170, 375);
      text('=2+2', 50, 335);
      text('001', 170, 295);
      text('E=mc^2', 40, 460);
      await writeFile(join(dir, 'input.pdf'), await doc.save());
      const run = async (format, range = '') => {
        await writeFile(join(dir, 'range.txt'), range);
        const { stdout } = await promisify(execFile)(python, ['-I', '-B', 'advanced.py', format], {
          cwd: dir,
          timeout: 15000,
        });
        const data = readPackage(await readFile(join(dir, 'result.' + format)), format);
        return { stats: JSON.parse(stdout), xml: (name) => Buffer.from(data.get(name)).toString() };
      };
      const word = await run('docx');
      assert.equal(word.stats.tables, 1);
      assert.equal(word.stats.math, 1);
      assert.equal(word.stats.pictures, 2);
      const xml = word.xml('word/document.xml');
      assert.match(xml, /<w:gridSpan w:val="2"/);
      assert.match(xml, /<w:shd/);
      assert.match(xml, /<w:drawing>/);
      assert.match(xml, /Totals/);
      const excel = await run('xlsx');
      const sheet = excel.xml('xl/worksheets/sheet1.xml');
      assert.match(sheet, /mergeCell ref="B2:C2"/);
      assert.match(sheet, /=2\+2/);
      assert.match(sheet, /001/);
      assert.doesNotMatch(sheet, /<f>/);
      await assert.rejects(run('docx', '2'));
      await assert.rejects(run('docx', '1-999999999'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
