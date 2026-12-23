import { Unzip, UnzipInflate, strFromU8 } from 'fflate';

// Bound actual inflated bytes as well as advertised lengths. Do not extract paths to disk.
export function readPackage(bytes, type) {
  const result = new Map();
  let total = 0,
    pending = 0;
  const invalid = () => {
    throw Error('文档包损坏、加密、含活动内容或超出解压限制');
  };
  if (bytes.length > 25 * 1024 * 1024 || bytes[0] !== 80 || bytes[1] !== 75) invalid();
  const archive = new Unzip((entry) => {
    const name = entry.name;
    if (
      result.size >= 3000 ||
      result.has(name) ||
      /(^\/|\\|\.\.\/|\0|vbaproject|activex|embeddings\/|externallinks\/)/i.test(name)
    )
      invalid();
    if (entry.originalSize > 64 * 1024 * 1024) invalid();
    const chunks = [];
    pending++;
    result.set(name, null);
    entry.ondata = (error, data, final) => {
      if (error || (total += data.length) > 96 * 1024 * 1024) invalid();
      chunks.push(data.slice());
      if (final) {
        const buffer = new Uint8Array(chunks.reduce((n, v) => n + v.length, 0));
        let pos = 0;
        for (const part of chunks) {
          buffer.set(part, pos);
          pos += part.length;
        }
        result.set(name, buffer);
        pending--;
        if (/\.(rels|xml)$/i.test(name)) {
          const text = strFromU8(buffer);
          if (
            /<!DOCTYPE|<!ENTITY|\0|macroEnabled|TargetMode\s*=\s*["']External|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE/i.test(
              text,
            )
          )
            invalid();
        }
      }
    };
    entry.start();
  });
  archive.register(UnzipInflate);
  for (let i = 0; i < bytes.length; i += 4096)
    archive.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
  const path = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' }[type];
  if (pending || !result.get(path) || !result.has('[Content_Types].xml')) invalid();
  return result;
}
