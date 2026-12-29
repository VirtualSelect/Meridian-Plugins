import { createWorker } from 'tesseract.js';
import { editable, pages, raster, readPDF } from '../pdf-tools/index.mjs';
import { bitmap } from '../image-tools/index.mjs';

function linesFromPDF(items, viewport) {
  const lines = [];
  let line;
  for (const item of items) {
    if (item.str) {
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      const h = Math.max(item.height, 1);
      if (![x, y, h, item.width].every(Number.isFinite)) throw Error('PDF 文字坐标无效');
      if (!line || Math.abs(line.baseline - y) > h * 0.5 || x > line.end + h * 2 || x < line.x - h) {
        line = { x, baseline: y, y: y - h, end: x, text: '' };
        lines.push(line);
      }
      line.text += (x > line.end + h * 0.2 ? ' ' : '') + item.str;
      line.end = Math.max(line.end, x + item.width);
      line.y = Math.min(line.y, y - h);
    }
    if (item.hasEOL) line = null;
  }
  return lines.filter(l => l.text.trim()).map(l => ({
    text: l.text.trim(), box: { x: l.x, y: l.y, width: l.end - l.x, height: l.baseline - l.y },
  }));
}

function scannedLines(data, scale) {
  const result = [];
  for (const block of data.blocks || []) {
    for (const paragraph of block.paragraphs || []) {
      for (const line of paragraph.lines || []) {
        const { x0, y0, x1, y1 } = line.bbox;
        if (!line.text.trim()) continue;
        result.push({ text: line.text.trim(), confidence: Math.round(line.confidence ?? data.confidence),
          box: { x: x0 / scale, y: y0 / scale, width: (x1 - x0) / scale, height: (y1 - y0) / scale } });
      }
    }
  }
  return result;
}

function overlaps(a, b) {
  const overlap = (x, w, y, h) => Math.min(x + w, y + h) - Math.max(x, y) > Math.min(w, h) / 2;
  return overlap(a.x, a.width, b.x, b.width) && overlap(a.y, a.height, b.y, b.height);
}

// OCR uses the same pinned, same-origin worker, WASM and trained data as the
// document center. Its plain-text export discards geometry, so read blocks here.
export async function mapPages(file, format, options, signal, check, visit, warn) {
  const { assetRoot = '/platform/office/' } = options;
  if (assetRoot !== '/platform/office/' && assetRoot !== '/mobile/translation/')
    throw Error('未授权的识别资源位置');
  let worker, stopped;
  const cancelled = new Promise((_, reject) => { stopped = reject; });
  const onStop = () => stopped(signal.reason);
  async function scan(c, scale) {
    try {
      check();
      if (!worker) {
        const root = location.origin + assetRoot.slice(0, -1);
        worker = await createWorker('chi_sim+eng', 1, {
          langPath: root, workerPath: root + '/ocr-worker.js', corePath: root + '/ocr-core.js',
          workerBlobURL: false, cacheMethod: 'none', gzip: true,
          errorHandler: () => stopped(Error('本机文字识别失败，请检查离线资源')),
        });
        if (signal.aborted) await worker.terminate();
        check();
      }
      const { data } = await worker.recognize(c, {}, { text: true, blocks: true });
      return scannedLines(data, scale);
    } finally {
      c.width = 0;
    }
  }

  function record(lines, page) {
    if (!lines.length) warn('第 ' + page + ' 页没有识别到可译文字。');
    if (lines.some(l => l.confidence < 65)) warn('第 ' + page + ' 页有低置信度识别结果，请对照原件校正。');
    for (const [i, line] of lines.entries()) {
      visit({ id: 'page' + page + '.' + (i + 1), page, ...line, location: '第 ' + page + ' 页 · 第 ' + (i + 1) + ' 行' });
    }
  }

  async function run() {
    warn('导出将重排文字，不覆盖原图或保留原版式。请核对阅读顺序、漏译、图表和识别结果。');
    if (format !== 'pdf') {
      if (options.ocr !== true) throw Error('图片需先允许本机中英文文字识别');
      record(await scan(await bitmap(file), 1), 1);
      return { pageCount: 1 };
    }
    await editable(file);
    check();
    return readPDF(file, async (doc, ops) => {
      const order = [...new Set(pages(options.pages, doc.numPages))];
      for (const [i, index] of order.entries()) {
        check(i, order.length);
        const page = await doc.getPage(index + 1);
        try {
          const { items } = await page.getTextContent();
          const lines = linesFromPDF(items, page.getViewport({ scale: 1 }));
          const paints = [ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageXObjectRepeat];
          const images = !lines.length || (await page.getOperatorList()).fnArray.some(n => paints.includes(n));
          if (images && options.ocr === true) {
            const extra = await scan(await raster(page, 2), 2);
            // Retain native text in overlapping areas to avoid translating it twice.
            const scanned = extra.filter(r => !lines.some(l => overlaps(l.box, r.box)));
            lines.push(...scanned);
            lines.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
          } else if (images) {
            warn('第 ' + (index + 1) + ' 页可能有扫描内容。未允许本机识别，仅读取原文字层。');
          }
          record(lines, index + 1);
        } finally {
          page.cleanup();
        }
      }
      return { pageCount: doc.numPages };
    }, check, assetRoot);
  }

  signal.addEventListener('abort', onStop, { once: true });
  try {
    return await Promise.race([run(), cancelled]);
  } finally {
    signal.removeEventListener('abort', onStop);
    await worker?.terminate();
  }
}
