import { pages, readPDF, raster } from '../pdf-tools/index.mjs';
import { encode } from '../image-tools/index.mjs';
import { extractGrids } from './grid.mjs';
import { officePackage } from './index.mjs';

function style(font = '', color = '000000') {
  // Don't interpolate untrusted PDF font names into OOXML.
  const family = /courier|mono|consolas/i.test(font)
    ? 'Courier New'
    : /times|^serif|songti|simsun/i.test(font)
      ? 'Times New Roman'
      : 'Arial';
  return { family, bold: /bold|black|heavy/i.test(font), italic: /italic|oblique/i.test(font), color };
}
function compose(items, view, appearance) {
  const lines = [];
  const tokens = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
    const size = Math.max(1, item.height);
    const width = item.width;
    if (![x, y, size, width].every(Number.isFinite)) throw Error('无效的 PDF 文字坐标');
    const text = item.str.trim().replace(/[\u2f00-\u2fd5]/g, (s) => s.normalize('NFKC'));
    tokens.push({ x, y, width, size, text, ...appearance?.(item) });
  }
  tokens.sort((a, b) => a.y - b.y);
  for (const t of tokens) {
    let line = lines.at(-1);
    if (!line || t.y - line.y > Math.min(t.size, line.size) * 0.4) {
      line = { y: t.y, size: t.size, tokens: [], cells: [] };
      lines.push(line);
    }
    line.tokens.push(t);
    line.size = Math.max(line.size, t.size);
  }
  for (const line of lines) {
    let end;
    for (const token of line.tokens.sort((a, b) => a.x - b.x)) {
      const gap = token.x - end;
      if (!line.cells.length || gap > token.size * 1.3) line.cells.push({ x: token.x, runs: [] });
      else if (gap > token.size * 0.15) token.text = ' ' + token.text;
      const cell = line.cells.at(-1),
        prev = cell.runs.at(-1);
      if (prev && ['size', 'family', 'color', 'bold', 'italic'].every((k) => prev[k] === token[k]))
        prev.text += token.text;
      else cell.runs.push(token);
      end = token.x + token.width;
      cell.end = end;
    }
    delete line.tokens;
  }
  return lines;
}

const value = (cell) => cell.runs.map((r) => r.text).join('');
// Match a partially filled row against nearby complete rows. Only insert
// blanks when every nonempty cell has a unique matching column.
function aligned(line, all, index) {
  const row = line.cells.map(value);
  const neighbours = [all[index - 1], all[index + 1], all[index - 2], all[index + 2]]
    .filter(Boolean)
    .sort((a, b) => b.cells.length - a.cells.length);
  for (const ref of neighbours) {
    if (ref.cells.length <= row.length || ref.cells.length > 256 || Math.abs(line.y - ref.y) > line.size * 5)
      continue;
    const mapped = ref.cells.map(() => ''),
      tolerance = Math.max(2, line.size / 3);
    let col = 0;
    for (const cell of line.cells) {
      while (col < mapped.length && ref.cells[col].x < cell.x - tolerance) col++;
      if (col === mapped.length || Math.abs(ref.cells[col].x - cell.x) > tolerance) {
        col = -1;
        break;
      }
      mapped[col++] = value(cell);
    }
    if (col >= 0) return mapped.slice(0, col);
  }
  return row;
}
export function textRows(items, viewport) {
  const lines = compose(items, viewport);
  return lines.map((line, i) => aligned(line, lines, i));
}

function analyze(list, ops, page) {
  const textOps = new Set([
    ops.showText,
    ops.showSpacedText,
    ops.nextLineShowText,
    ops.nextLineSetSpacingShowText,
  ]);
  // The text API may merge several draw operations into one item. Match
  // glyphs in content-stream order, including repeated words of different colors.
  const spans = [],
    stack = [];
  const normalize = (text) => text.normalize('NFKC').replace(/\s/g, '');
  let offset = 0,
    span = 0;
  const chunks = [];
  let fill = '000000',
    unsupported = false;
  for (let i = 0; i < list.fnArray.length; i++) {
    const op = list.fnArray[i],
      args = list.argsArray[i];
    if (op === ops.save) stack.push(fill);
    if (op === ops.restore) fill = stack.pop() || '000000';
    if (op === ops.setFillRGBColor && /^#[0-9a-f]{6}$/i.test(args[0])) fill = args[0].slice(1);
    if (op === ops.setTextRenderingMode && args[0] >= 3) unsupported = true;
    if (op === ops.showText) {
      const text = normalize(args[0].map((g) => g?.unicode || '').join(''));
      if (text) {
        chunks.push(text);
        offset += text.length;
        if (spans.at(-1)?.fill === fill) spans.at(-1).end = offset;
        else spans.push({ end: offset, fill });
      }
    }
  }
  const glyphs = chunks.join('');
  offset = 0;
  return {
    unsupported,
    graphics: (i) => !textOps.has(list.fnArray[i]),
    appearance(item) {
      const font = page.commonObjs.has(item.fontName) ? page.commonObjs.get(item.fontName).name : '';
      const key = normalize(item.str);
      if (!glyphs.startsWith(key, offset)) return style(font);
      const start = offset;
      while (span < spans.length && spans[span].end <= start) span++;
      offset += key.length;
      return style(font, spans[span]?.fill);
    },
  };
}

// When the remaining drawing is separate from text, keep it inline so
// readers that ignore floating objects can still show and select it.
function figureBox(pixels, w, h, scale, lines) {
  let left = w,
    right = -1,
    top = h,
    bottom = -1;
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] === 0xffffffff) continue;
    const x = i % w,
      y = Math.floor(i / w);
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    bottom = y;
  }
  if (right < 0) return null;
  right++;
  bottom++;
  const x = left / scale,
    y = top / scale,
    end = bottom / scale;
  const near = lines.filter((l) =>
    l.grid
      ? l.grid.top < end + 2 && l.grid.bottom > y - 2
      : l.y + l.size * 0.25 > y - 2 && l.y - l.size * 0.85 < end + 1,
  );
  if (
    right - left < scale * 12 ||
    bottom - top < scale * 12 ||
    bottom > h - scale * 4 ||
    near.some((l) => l.grid)
  )
    return false;
  const before = near.every((l) => l.cells.every((c) => c.end < x - 3));
  const after = near.every((l) => l.cells.every((c) => c.x > right / scale + 3));
  if (!before && !after) return false;
  const start = Math.min(y, ...near.map((l) => l.y - l.size));
  const stop = Math.max(end + 2, ...near.map((l) => l.y + l.size * 0.3));
  if (start < 1 || stop > h / scale - 2) return false;
  return { left, top, width: right - left, height: bottom - top, x, y, start, stop, near, before };
}

async function picture(page, view, filter, id, check, section) {
  const scale = Math.min(2.25, Math.sqrt(12000000 / (view.width * view.height)));
  const c = await raster(page, scale, filter);
  let figure;
  try {
    check();
    if (filter) {
      const ctx = c.getContext('2d');
      const pixels = new Uint32Array(ctx.getImageData(0, 0, c.width, c.height).data.buffer);
      const grids = extractGrids(pixels, c.width, c.height, scale, section.lines);
      if (grids.length) {
        ctx.fillStyle = '#fff';
        for (const grid of grids) {
          const x = Math.max(0, Math.floor(grid.xs[0] * scale) - 3),
            y = Math.max(0, Math.floor(grid.top * scale) - 3);
          const right = Math.min(c.width, Math.ceil(grid.xs.at(-1) * scale) + 4),
            bottom = Math.min(c.height, Math.ceil(grid.bottom * scale) + 4);
          ctx.fillRect(x, y, right - x, bottom - y);
          for (let row = y; row < bottom; row++)
            pixels.fill(0xffffffff, row * c.width + x, row * c.width + right);
        }
        section.lines = [
          ...section.lines.filter((l) => !grids.some((g) => l.y >= g.top && l.y < g.bottom)),
          ...grids.map((grid) => ({ y: grid.top, grid })),
        ].sort((a, b) => a.y - b.y);
      }
      figure = figureBox(pixels, c.width, c.height, scale, section.lines);
      if (figure === null) return;
      if (figure) {
        const crop = ctx.getImageData(figure.left, figure.top, figure.width, figure.height);
        c.width = figure.width;
        c.height = figure.height;
        ctx.putImageData(crop, 0, 0);
        const grouped = new Set(figure.near);
        section.lines = section.lines.filter((line) => !grouped.has(line));
        section.lines.push({ y: figure.start, figure });
        section.lines.sort((a, b) => a.y - b.y);
      }
    }
    let fmt = 'png',
      blob = await encode(c, fmt);
    if (blob.size > 1024 * 1024) {
      const jpeg = await encode(c, 'jpg', 94);
      if (jpeg.size < blob.size) {
        fmt = 'jpg';
        blob = jpeg;
      }
    }
    return {
      id,
      name: 'media/page-' + id + '.' + fmt,
      bytes: new Uint8Array(await blob.arrayBuffer()),
      width: figure ? figure.width / scale : view.width,
      height: figure ? figure.height / scale : view.height,
      figure: !!figure,
      fullPage: true,
    };
  } finally {
    c.width = 0;
  }
}

export async function rebuild(file, o, check) {
  const sheet = o.format === 'xlsx',
    layout = o.wordMode ? o.wordMode === 'image' : !!o.layout,
    textOnly = o.wordMode === 'text';
  const images = new Map(),
    rows = [],
    sections = [],
    flattened = [];
  let size = 0,
    count = 0;
  return readPDF(
    file,
    async (doc, ops) => {
      const order = pages(o.range, doc.numPages);
      for (const [index, i] of order.entries()) {
        check(index + 1, order.length);
        const page = await doc.getPage(i + 1);
        try {
          const view = page.getViewport({ scale: 1 });
          const { items } = sheet || !layout ? await page.getTextContent() : { items: [] };
          if ((count += items.length) > 150000) throw Error('文字过多，请减少选页');
          if (sheet) {
            const lines = textRows(items, view);
            if (!lines.length) throw Error('第 ' + (i + 1) + ' 页无文字层，请先识别为可搜索 PDF');
            if (index) rows.push([]);
            for (const row of lines) {
              if (row.length > 16384 || row.some((cell) => cell.length > 32767))
                throw Error('文字超过表格容量');
              rows.push(row);
            }
            continue;
          }
          const { width, height } = view;
          if (!textOnly && !(width >= 72 && height >= 72 && width <= 1584 && height <= 1584))
            throw Error('页面尺寸超出 Word 支持范围');
          let lines = [],
            filter;
          if (textOnly) {
            const text = textRows(items, view).map((row) => row.join('    '));
            if (!text.length)
              throw Error('第 ' + (i + 1) + ' 页无文字层，请先识别为可搜索 PDF 或使用图文模式');
            sections.push({ width, height, text });
            continue;
          }
          if (!layout && items.length) {
            const info = analyze(await page.getOperatorList(), ops, page);
            const rotated = items.some((t) => {
              if (!t.str?.trim()) return false;
              const [a, b] = t.transform,
                [x, y, u, v] = view.transform;
              return a * x + b * u <= 0 || Math.abs(a * y + b * v) > Math.abs(a * x + b * u) * 0.03;
            });
            if (!info.unsupported && !rotated) {
              lines = compose(items, view, info.appearance);
              // Fall back page by page when horizontal text cannot be placed
              // safely, rather than clipping a footer or overflowing the next sheet.
              const dense = lines.some(
                (line, j) =>
                  line.cells.length > 60 ||
                  line.cells.some((cell) => cell.x < 0 || cell.x >= width) ||
                  line.y <= 0 ||
                  line.y + line.size * 0.23 > height - 2 ||
                  (j > 0 && line.y - lines[j - 1].y < line.size * 0.72),
              );
              if (dense) lines = [];
              if (lines.length) filter = info.graphics;
            }
          }
          if (!layout && !lines.length) flattened.push(i + 1);
          check();
          const section = { width, height, lines };
          const image = await picture(page, view, filter, index + 1, check, section);
          if (image) {
            if ((size += image.bytes.length) > 64 * 1024 * 1024)
              throw Error('版式图片超过 64 MiB，请减少选页');
            images.set(image.id, image);
          }
          sections.push({ ...section, image });
        } finally {
          page.cleanup();
        }
      }
      check();
      const result = officePackage(sheet ? rows : sections, sheet, images);
      if (flattened.length)
        result.warning = '第 ' + flattened.join('、') + ' 页为扫描页或版式复杂，已按整页图片保留。';
      return result;
    },
    check,
  );
}
