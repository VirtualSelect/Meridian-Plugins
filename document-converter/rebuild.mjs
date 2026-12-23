import { pages, readPDF, raster } from '../pdf-tools/index.mjs';
import { encode } from '../image-tools/index.mjs';
import { officePackage } from './index.mjs';

// PDF coordinates refer to a baseline, not a logical table. Group nearby baselines
// first, then split columns at whitespace wider than a typical glyph.
export function textRows(items, viewport) {
  const tokens = items
    .filter((t) => t.str?.trim())
    .map((t) => {
      const [x, y] = viewport.convertToViewportPoint(t.transform[4], t.transform[5]);
      return { x, y, width: t.width, size: Math.max(1, t.height), text: t.str.trim() };
    })
    .sort((a, b) => a.y - b.y);
  const lines = [];
  for (const token of tokens) {
    let line = lines.at(-1);
    if (!line || token.y - line[0].y > Math.min(token.size, line[0].size) * 0.4) lines.push((line = []));
    line.push(token);
  }
  return lines.map((line) => {
    const cells = [];
    let end;
    for (const token of line.sort((a, b) => a.x - b.x)) {
      const gap = token.x - end;
      if (!cells.length || gap > token.size * 1.3) cells.push(token.text);
      else cells[cells.length - 1] += (gap > token.size * 0.15 ? ' ' : '') + token.text;
      end = token.x + token.width;
    }
    return cells;
  });
}

export async function rebuild(file, o, check) {
  const sheet = o.format === 'xlsx',
    layout = !sheet && o.layout;
  const images = new Map(),
    rows = [],
    paragraphs = [];
  let size = 0,
    count = 0;
  return readPDF(
    file,
    async (doc) => {
      const order = pages(o.range, doc.numPages);
      for (const [index, i] of order.entries()) {
        check(index + 1, order.length);
        const page = await doc.getPage(i + 1);
        try {
          const view = page.getViewport({ scale: 1 });
          if (layout) {
            const c = await raster(page, 1.8);
            const bytes = new Uint8Array(await (await encode(c, 'jpg', 92)).arrayBuffer());
            c.width = 0;
            if ((size += bytes.length) > 64 * 1024 * 1024) throw Error('版式图片超过 64 MiB，请减少选页');
            const id = index + 1,
              key = 'page-' + id;
            images.set(key, {
              id,
              name: 'media/' + key + '.jpg',
              bytes,
              width: view.width,
              height: view.height,
              fullPage: true,
            });
            paragraphs.push(key);
          } else {
            const { items } = await page.getTextContent();
            if ((count += items.length) > 150000) throw Error('文字过多，请减少选页');
            const lines = textRows(items, view);
            if (!lines.length)
              throw Error('第 ' + (i + 1) + ' 页无文字层，请先识别为可搜索 PDF 或使用版式模式');
            if (sheet && index) rows.push([]);
            for (const row of lines) {
              if (row.length > 16384 || row.some((cell) => cell.length > 32767))
                throw Error('文字超过表格容量');
              rows.push(row);
              paragraphs.push(row.join('    '));
            }
            if (index + 1 < order.length) paragraphs.push('\f');
          }
        } finally {
          page.cleanup();
        }
      }
      check();
      return officePackage(sheet ? rows : paragraphs.join('\n'), sheet, images);
    },
    check,
  );
}
