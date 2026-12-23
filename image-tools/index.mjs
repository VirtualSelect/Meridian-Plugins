export function canvas(w, h) {
  w = Math.round(w);
  h = Math.round(h);
  if (!(w > 0 && h > 0 && w <= 16384 && h <= 16384 && w * h <= 24000000))
    throw Error('图像尺寸超出 2400 万像素限制');
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export async function bitmap(file, options = {}) {
  const bytes = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
  const view = new DataView(bytes.buffer);
  let w, h;
  if (bytes.length > 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    w = view.getUint32(16);
    h = view.getUint32(20);
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 255; ) {
      const marker = bytes[i + 1];
      if (marker === 255) {
        i++;
        continue;
      }
      if ([192, 193, 194].includes(marker)) {
        h = view.getUint16(i + 5);
        w = view.getUint16(i + 7);
        break;
      }
      const length = view.getUint16(i + 2);
      if (length < 2) break;
      i += 2 + length;
    }
  }
  if (!w || !h || w * h > 24000000 || Math.max(w, h) > 16384)
    throw Error('只接受有效的 PNG、JPEG 图片，最多 2400 万像素');
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const left = +options.left || 0,
      top = +options.top || 0;
    const width = +options.cropWidth || img.width - left,
      height = +options.cropHeight || img.height - top;
    if (
      Math.min(left, top) < 0 ||
      width <= 0 ||
      height <= 0 ||
      left + width > img.width ||
      top + height > img.height
    )
      throw Error('裁剪框超出图片范围');
    const turn = Number(options.turn || 0);
    if (![0, 90, 180, 270].includes(turn)) throw Error('旋转角度无效');
    const swapped = turn % 180 !== 0;
    const x = swapped ? height : width,
      y = swapped ? width : height;
    const scale = Math.min(1, (+options.width || x) / x, (+options.height || y) / y);
    const c = canvas(x * scale, y * scale);
    const ctx = c.getContext('2d');
    if (options.format !== 'png') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(c.width / 2, c.height / 2);
    if (options.mirror) ctx.scale(-1, 1);
    ctx.rotate((turn * Math.PI) / 180);
    const dx = swapped ? c.height : c.width,
      dy = swapped ? c.width : c.height;
    ctx.drawImage(img, left, top, width, height, -dx / 2, -dy / 2, dx, dy);
    return c;
  } finally {
    img.close();
  }
}

export function encode(c, format = 'jpg', quality = 85) {
  return new Promise((resolve, reject) =>
    c.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error('编码失败'))),
      format === 'png' ? 'image/png' : 'image/jpeg',
      Math.min(1, Math.max(0.1, quality / 100)),
    ),
  );
}

export async function appendImage(doc, c, options = {}) {
  const png = options.format === 'png';
  const data = await (await encode(c, options.format, options.quality)).arrayBuffer();
  const image = png ? await doc.embedPng(data) : await doc.embedJpg(data);
  const margin = Number(options.margin ?? 20);
  const paper =
    options.paper === 'original'
      ? [c.width + 2 * margin, c.height + 2 * margin]
      : options.paper === 'landscape'
        ? [842, 595]
        : [595, 842];
  const [width, height] = paper;
  const scale = Math.min((width - 2 * margin) / c.width, (height - 2 * margin) / c.height);
  if (!Number.isFinite(scale) || scale <= 0 || margin < 0) throw Error('页边距无效');
  const w = c.width * scale,
    h = c.height * scale;
  doc.addPage(paper).drawImage(image, { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h });
}
