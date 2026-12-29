import { PDFDocument, degrees, PDFName } from 'pdf-lib';
import { canvas, bitmap, appendImage, encode } from '../image-tools/index.mjs';

export function pages(range, count) {
  if (!count || count > 300) throw Error('请使用 1 至 300 页的文件');
  if (!range?.trim()) return Array.from({ length: count }, (_, i) => i);
  const indexes = [];
  for (const part of range.split(/[,，]/)) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) throw Error('页码示例 3,1,5-8');
    const start = +m[1],
      end = +(m[2] || m[1]);
    if (start < 1 || end < start || end > count || indexes.length + end - start + 1 > 300)
      throw Error('页码越界或选页过多');
    for (let i = start; i <= end; i++) indexes.push(i - 1);
  }
  return indexes;
}

export const pdfBlob = async (doc) => new Blob([await doc.save()], { type: 'application/pdf' });
export async function editable(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw Error('不是有效 PDF');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const blocked = ['AcroForm', 'Perms', 'OpenAction', 'AA', 'Collection', 'Names'];
  if (doc.isEncrypted || blocked.some((k) => doc.catalog.has(PDFName.of(k))))
    throw Error('无法安全改写加密、签名、交互表单或含嵌入对象的 PDF');
  pages('', doc.getPageCount());
  return doc;
}

export async function arrange(files, o, check) {
  const out = await PDFDocument.create();
  const results = [];
  const ranges = o.range?.split(';') || [];
  if (ranges.length > 1 && ranges.length !== files.length) throw Error('分段页码须与文件数量一致');
  for (const [index, file] of files.entries()) {
    check();
    if (/\.jpe?g$|\.png$/i.test(file.name) && o.images) {
      if (out.getPageCount() >= 300) throw Error('合并后超过 300 页');
      await appendImage(out, await bitmap(file, o), o);
      continue;
    }
    const src = await editable(file);
    const order = pages(ranges.length > 1 ? ranges[index] : o.range, src.getPageCount());
    if (out.getPageCount() + order.length > 300) throw Error('合并后超过 300 页');
    const copies = await out.copyPages(src, order);
    for (const page of copies) {
      check();
      page.setRotation(degrees((page.getRotation().angle + Number(o.rotate || 0)) % 360));
      out.addPage(page);
      if (o.split) {
        const single = await PDFDocument.create();
        single.addPage((await single.copyPages(out, [out.getPageCount() - 1]))[0]);
        results.push(await pdfBlob(single));
      }
    }
  }
  return o.split ? results : [await pdfBlob(out)];
}

export async function readPDF(file, fn, check, assetRoot = '/platform/office/') {
  if (assetRoot !== '/platform/office/' && assetRoot !== '/mobile/translation/')
    throw Error('未授权的 PDF 资源位置');
  const pdf = await import('pdfjs-dist/build/pdf.mjs');
  const data = await file.arrayBuffer();
  pdf.GlobalWorkerOptions.workerSrc = assetRoot + 'pdf.worker.js';
  const task = pdf.getDocument({
    data,
    isEvalSupported: false,
    useWasm: false,
    useSystemFonts: true,
    maxImageSize: 24000000,
    disableAutoFetch: true,
  });
  try {
    const doc = await task.promise;
    check();
    pages('', doc.numPages);
    return await fn(doc, pdf.OPS);
  } finally {
    await task.destroy();
  }
}

export async function raster(page, scale = 1.6, operationsFilter) {
  const viewport = page.getViewport({ scale });
  const c = canvas(viewport.width, viewport.height);
  await page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport, operationsFilter }).promise;
  return c;
}

export async function textLayer(page) {
  const { items } = await page.getTextContent();
  return items
    .map((i) => (i.str || '') + (i.hasEOL ? '\n' : ' '))
    .join('')
    .trim();
}

export async function processPDF(file, action, o, check) {
  const rewrite = action === 'finish-pdf';
  const source = rewrite ? await editable(file) : null;
  const out = rewrite && o.compress ? await PDFDocument.create() : source;
  const results = [];
  return readPDF(
    file,
    async (doc) => {
      const order = pages(o.range, doc.numPages);
      for (const [index, i] of order.entries()) {
        check(index + 1, order.length);
        const page = await doc.getPage(i + 1);
        if (action === 'extract-text') {
          results.push('第 ' + (i + 1) + ' 页\n' + ((await textLayer(page)) || '（无文本层，请使用 OCR）'));
        } else if (!rewrite) {
          results.push(await encode(await raster(page, Number(o.scale || 1.6)), o.format, o.quality));
        } else {
          const viewport = page.getViewport({ scale: 1 });
          const { width: w, height: h } = viewport;
          let target = source.getPage(i);
          if (o.compress) {
            const bytes = await (await encode(await raster(page, 1.35), 'jpg', o.quality)).arrayBuffer();
            target = out.addPage([w, h]);
            target.drawImage(await out.embedJpg(bytes), { x: 0, y: 0, width: w, height: h });
          }
          if (o.watermark || o.numbers) {
            const layer = canvas(target.getWidth() * 1.5, target.getHeight() * 1.5);
            const ctx = layer.getContext('2d');
            ctx.textAlign = 'center';
            if (o.numbers) {
              ctx.font = '18px sans-serif';
              ctx.fillText(String(i + 1), layer.width / 2, layer.height - 26);
            }
            if (o.watermark) {
              ctx.translate(layer.width / 2, layer.height / 2);
              ctx.rotate(-0.46);
              ctx.globalAlpha = 0.22;
              ctx.font = 'bold 62px sans-serif';
              ctx.fillText(o.watermark, 0, 0, layer.width * 0.85);
            }
            target.drawImage(await out.embedPng(await (await encode(layer, 'png')).arrayBuffer()), {
              x: 0,
              y: 0,
              width: target.getWidth(),
              height: target.getHeight(),
            });
          }
        }
        page.cleanup();
      }
      if (rewrite) {
        const result = await pdfBlob(out);
        return [
          o.compress && !o.watermark && !o.numbers && !o.range && result.size >= file.size ? file : result,
        ];
      }
      if (action === 'extract-text') return [new Blob([results.join('\n\n')], { type: 'text/plain' })];
      return results;
    },
    check,
  );
}
