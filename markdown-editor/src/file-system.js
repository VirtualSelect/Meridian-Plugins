import { directory, output } from '../../web-sdk/client.js';
const encoder = new TextEncoder();
export const markdownName = name => /\.(md|markdown)$/i.test(name);
export const imageName = name => /\.(png|jpe?g|gif|webp)$/i.test(name);


export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function documentState(name, source = {}) {
  return {
    id: newId(), text: '', clean: '', eol: '\n', bom: false, baseline: null,
    images: {}, name, mode: 'ir', version: 0, staged: 0, ...source,
  };
}

export function decode(bytes) {
  const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('文件编码无法识别，请先转换为 UTF-8。'); }
  if (text.includes('\0')) throw Error('文件含有二进制内容，请选择 Markdown 文档。');
  const eol = text.match(/\r\n|\r|\n/)?.[0] || '\n';
  return { text: text.replace(/\r\n?/g, '\n'), eol, bom };
}

export function encode(doc) {
  return encoder.encode((doc.bom ? '\uFEFF' : '') + doc.text.replaceAll('\n', doc.eol));
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export async function readDocument(file) {
  if (!markdownName(file.name)) throw Error('请选择 .md 或 .markdown 文件。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const content = decode(bytes);
  return { ...content, clean: content.text, baseline: crypto.subtle ? await digest(bytes) : null, bytes };
}

export function dataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function imagePath(src) {
  if (!src || /^(?:[a-z][\w+.-]*:|[\\/])/i.test(src)) return;
  try {
    const parts = decodeURIComponent(src.split(/[?#]/)[0]).replaceAll('\\', '/').split('/');
    if (parts.some(part => part.includes(':') || part.includes('\0')) || !imageName(parts.at(-1))) return;
    return parts.filter(part => part && part !== '.');
  } catch { return; }
}

export async function localImage(doc, src) {
  const parts = imagePath(src);
  if (!parts) return;
  const path = parts.join('/');
  if (Object.hasOwn(doc.images, path)) return doc.images[path];
  if (doc.directory) return directory.readAsset(doc.directory, doc.root, src);
}

export const download = output.download;
