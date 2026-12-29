import { PDFDocument } from 'pdf-lib';
import { zipSync } from 'fflate';
import { officePackage } from '../document-converter/index.mjs';
import { appendImage, canvas, encode } from '../image-tools/index.mjs';
import { pdfBlob } from '../pdf-tools/index.mjs';
import { escapeMarkdown } from './text.mjs';

function wrapped(ctx, text, width) {
  const lines = [];
  for (const raw of text.split(/\r\n|\r|\n/g)) {
    const chars = [...raw];
    for (let pos = 0; pos < Math.max(chars.length, 1);) {
      let lo = 1, hi = Math.min(160, chars.length - pos);
      while (lo < hi) {
        const n = Math.ceil((lo + hi) / 2);
        if (ctx.measureText(chars.slice(pos, pos + n).join('')).width > width) hi = n - 1;
        else lo = n;
      }
      lines.push(chars.slice(pos, pos + lo).join(''));
      pos += lo;
    }
  }
  return lines;
}

async function rasterPages(rows, layout, format, check) {
  const parallel = layout === 'parallel';
  const pdf = format === 'pdf' && await PDFDocument.create();
  const w = parallel ? 1684 : 1190, h = parallel ? 1190 : 1684;
  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  const margin = 70, width = parallel ? w / 2 - margin - 24 : w - margin * 2;
  let count = 0, bytes = 0, y;
  const images = {};
  function start() {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'top';
    ctx.font = '26px sans-serif';
    y = margin;
  }
  async function finish() {
    check();
    if (++count > 300) throw Error('重排后超过 300 页，请分批导出');
    if (pdf) {
      await appendImage(pdf, c, { format: 'jpg', paper: parallel ? 'landscape' : 'a4', margin: 0, quality: 94 });
    } else {
      const blob = await encode(c, format);
      bytes += blob.size;
      if (bytes > 64 * 1024 * 1024) throw Error('分页图片超过 64 MiB，请分批导出');
      images['page-' + String(count).padStart(3, '0') + '.' + format] = new Uint8Array(await blob.arrayBuffer());
    }
    start();
  }
  try {
    start();
    for (const [i, row] of rows.entries()) {
      check(i, rows.length);
      const [left, right] = row.map(s => wrapped(ctx, s, width));
      if (layout === 'stacked') left.push(...right);
      for (let l = 0; l < Math.max(left.length, parallel ? right.length : 0); l++) {
        if (y + 40 > h - margin) await finish();
        ctx.fillStyle = parallel ? '#4e657c' : '#1b2f45';
        ctx.fillText(left[l] || '', margin, y);
        if (parallel) {
          ctx.fillStyle = '#1b2f45';
          ctx.fillText(right[l] || '', w / 2 + 24, y);
        }
        y += 40;
      }
      y += 18;
    }
    await finish();
    if (pdf) return pdfBlob(pdf);
    if (count > 1) return new Blob([zipSync(images, { level: 0 })], { type: 'application/zip' });
    return new Blob(Object.values(images), { type: format === 'png' ? 'image/png' : 'image/jpeg' });
  } finally {
    c.width = 0;
  }
}

function table(rows, md) {
  const value = s => (md ? escapeMarkdown(s) : s.replaceAll('|', '\\|')).replace(/[\r\n]+/g, ' ');
  return ['| 原文 | 译文 |', '| --- | --- |', ...rows.map(row => '| ' + row.map(value).join(' | ') + ' |')].join('\n');
}

// Parallel TXT reserves one real tab per pair and one LF between pairs.
// Escape literal backslashes first so a typed "\n" remains distinct from LF.
function textColumn(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('\r', '\\r').replaceAll('\n', '\\n').replaceAll('\t', '\\t')
    .replace(/[\v\f\u001c-\u001e\u0085\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export async function reflow(segments, translations, layout, format, check) {
  const rows = segments.map(s => layout === 'target'
    ? [translations.get(s.id) ?? s.text] : [s.text, translations.get(s.id) ?? s.text]);
  if (['pdf', 'png', 'jpg'].includes(format)) return rasterPages(rows, layout, format, check);
  if (format === 'xlsx') {
    const data = layout === 'stacked'
      ? rows.flatMap(([a, b], i) => [[segments[i].location, '原文', a], [segments[i].location, '译文', b]])
      : rows.map((row, i) => [segments[i].location, ...row]);
    if (data.some(row => row.some(text => text.length > 32767))) throw Error('部分段落超过 Excel 单元格上限');
    const header = { target: ['位置', '译文'], parallel: ['位置', '原文', '译文'], stacked: ['位置', '类型', '正文'] };
    return officePackage([header[layout], ...data], true);
  }
  if (format === 'txt' && layout === 'parallel') {
    return new Blob([rows.map(row => row.map(textColumn).join('\t')).join('\n')], { type:'text/plain' });
  }
  const md = format === 'md';
  const text = layout === 'parallel' ? table(rows, md) : rows.map(row =>
    row.map(value => md ? escapeMarkdown(value) : value).join('\n')
  ).join(layout === 'stacked' ? '\n\n' : '\n');
  // Only the generated side-by-side table uses the converter's Markdown parser.
  if (format === 'docx') return officePackage(layout === 'parallel' ? text : [{ text: text.split(/\r\n|\r|\n/) }]);
  return new Blob([text], { type: md ? 'text/markdown' : 'text/plain' });
}
