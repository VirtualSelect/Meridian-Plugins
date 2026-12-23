import { rebuild } from '../document-converter/rebuild.mjs';
import { PDFDocument } from 'pdf-lib';
import { zipSync } from 'fflate';
import { arrange, processPDF, pdfBlob, readPDF, raster } from '../pdf-tools/index.mjs';
import { bitmap, appendImage, encode } from '../image-tools/index.mjs';
import { convert } from '../document-converter/index.mjs';
import { recognize } from '../ocr/index.mjs';

export async function preview(file, index = 1) {
  if (/\.pdf$/i.test(file.name))
    return readPDF(
      file,
      async (doc) => {
        const page = await doc.getPage(Math.min(doc.numPages, index));
        const scale = Math.min(2, 900 / page.getViewport({ scale: 1 }).width);
        return { count: doc.numPages, blob: await encode(await raster(page, scale)) };
      },
      () => {},
    );
  return { count: 1, blob: await encode(await bitmap(file, { width: 900, height: 1200 })) };
}
export async function archive(files) {
  const entries = Object.create(null);
  let count = 0;
  for (const file of files)
    entries[++count + '-' + file.name.replace(/[\\/]/g, '_')] = new Uint8Array(await file.arrayBuffer());
  return new Blob([zipSync(entries, { level: 0 })], { type: 'application/zip' });
}

function operation(fn) {
  return async (files, action, o, signal, progress = () => {}) => {
    const check = (n, total) => {
      signal.throwIfAborted();
      if (n) progress(n, total);
    };
    check();
    const result = await fn(files, action, o, check, signal);
    check();
    if (!result) throw Error('不支持该操作');
    return result;
  };
}
export const pdf = /* @__PURE__ */ operation(async (files, action, o, check) => {
  if (action === 'arrange-pages') return arrange(files, o, check);
  if (['extract-text', 'render-pages', 'finish-pdf'].includes(action))
    return processPDF(files[0], action, o, check);
});
export const images = /* @__PURE__ */ operation(async (files, action, o, check) => {
  if (action === 'resize-image') return [await encode(await bitmap(files[0], o), o.format, o.quality)];
  if (action === 'images-to-pdf') {
    const doc = await PDFDocument.create();
    for (const file of files) {
      check();
      await appendImage(doc, await bitmap(file, o), o);
    }
    return [await pdfBlob(doc)];
  }
});
export const ocr = /* @__PURE__ */ operation(async (files, action, o, check, signal) => {
  if (action === 'recognize-pages') return recognize(files[0], o, check, signal);
});
export const converter = /* @__PURE__ */ operation(async (files, action, o, check) => {
  if (action === 'rebuild-document') return [await rebuild(files[0], o, check)];
  if (['extract-document', 'export-table', 'import-table', 'export-note'].includes(action))
    return [await convert(files[0], action, o, check)];
});
export async function run(files, action, ...args) {
  const handler =
    action === 'recognize-pages'
      ? ocr
      : ['images-to-pdf', 'resize-image'].includes(action)
        ? images
        : ['arrange-pages', 'extract-text', 'render-pages', 'finish-pdf'].includes(action)
          ? pdf
          : converter;
  return handler(files, action, ...args);
}
