import { createWorker } from 'tesseract.js';
import { PDFDocument } from 'pdf-lib';
import { readPDF, pages, raster, textLayer, editable, pdfBlob } from '../pdf-tools/index.mjs';
import { bitmap } from '../image-tools/index.mjs';

export async function recognize(file, o, check, signal) {
  const isPDF = /\.pdf$/i.test(file.name);
  const search = o.format === 'pdf';
  const out = search ? await PDFDocument.create() : null;
  const source = search && isPDF ? await editable(file) : null;
  const lines = [];
  let worker;
  let cancel;
  const cancelled = new Promise((_, reject) => {
    cancel = reject;
  });
  const stop = () => cancel(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  async function run(doc) {
    const order = doc ? pages(o.range, doc.numPages) : [0];
    for (const [index, i] of order.entries()) {
      check(index + 1, order.length);
      const page = doc && (await doc.getPage(i + 1));
      const text = page && !o.force ? await textLayer(page) : '';
      if (text) {
        lines.push('第 ' + (i + 1) + ' 页 · 原文\n' + text);
        if (out) out.addPage((await out.copyPages(source, [i]))[0]);
        continue;
      }
      const c = page ? await raster(page, 2) : await bitmap(file);
      if (!worker) {
        const root = location.origin + '/platform/office';
        worker = await createWorker(o.language || 'chi_sim+eng', 1, {
          langPath: root,
          workerPath: root + '/ocr-worker.js',
          corePath: root + '/ocr-core.js',
          workerBlobURL: false,
          cacheMethod: 'none',
          gzip: true,
          errorHandler: () => {},
        });
        if (signal.aborted) await worker.terminate();
        signal.throwIfAborted();
      }
      const { data } = await worker.recognize(c, {}, { text: true, pdf: search, blocks: true });
      const uncertain = (data.blocks || [])
        .flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)))
        .filter((w) => w.confidence < Math.min(100, Math.max(0, Number(o.threshold ?? 65))))
        .slice(0, 40)
        .map((w) => w.text + ' (' + w.bbox.x0 + ', ' + w.bbox.y0 + ')');
      lines.push(
        '第 ' +
          (i + 1) +
          ' 页 · 置信度 ' +
          data.confidence +
          '%\n' +
          data.text +
          (uncertain.length ? '\n需核对（像素坐标） ' + uncertain.join('、') : ''),
      );
      if (out) {
        const scanned = await PDFDocument.load(data.pdf);
        const [copy] = await out.copyPages(scanned, [0]);
        if (page) {
          // Tesseract may interpret raster pixels as points. Retain the source
          // page size and apply the same transform to the image and OCR text.
          const { width, height } = page.getViewport({ scale: 1 });
          copy.scale(width / copy.getWidth(), height / copy.getHeight());
        }
        out.addPage(copy);
      }
      c.width = 0;
      page?.cleanup();
    }
  }
  try {
    signal.throwIfAborted();
    await Promise.race([isPDF ? readPDF(file, run, check) : run(), cancelled]);
    const result = [new Blob([lines.join('\n\n')], { type: 'text/plain' })];
    if (out) result.unshift(await pdfBlob(out));
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
    await worker?.terminate();
  }
}
