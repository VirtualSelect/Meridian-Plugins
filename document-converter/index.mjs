import { zipSync, strToU8, strFromU8 } from 'fflate';
import { wordPages } from './word-pages.mjs';
import { noteExport, drawing } from './rich.mjs';
import Papa from 'papaparse';
import { PDFDocument } from 'pdf-lib';
import { readPackage } from './archive.mjs';
import { canvas, appendImage } from '../image-tools/index.mjs';
import { pdfBlob } from '../pdf-tools/index.mjs';

const xml = (text) =>
  String(text)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relations = (target) =>
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  target +
  '</Relationships>';
const mainNS = 'http://schemas.openxmlformats.org/';
export function officePackage(content, table = false, images = new Map()) {
  const path = table ? 'xl/workbook.xml' : 'word/document.xml';
  const subtype = table ? 'spreadsheetml.sheet' : 'wordprocessingml.document';
  const files = {
    '[Content_Types].xml':
      '<Types xmlns="' +
      mainNS +
      'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/' +
      path +
      '" ContentType="application/vnd.openxmlformats-officedocument.' +
      subtype +
      '.main+xml"/>' +
      (table
        ? '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        : '') +
      '</Types>',
    '_rels/.rels': relations(
      '<Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="' + path + '"/>',
    ),
  };
  if (table) {
    const ns = mainNS + 'spreadsheetml/2006/main';
    files[path] =
      '<workbook xmlns="' +
      ns +
      '" xmlns:r="' +
      rel +
      '"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';
    files['xl/_rels/workbook.xml.rels'] = relations(
      '<Relationship Id="rId1" Type="' + rel + '/worksheet" Target="worksheets/sheet1.xml"/>',
    );
    files['xl/worksheets/sheet1.xml'] =
      '<worksheet xmlns="' +
      ns +
      '"><sheetData>' +
      content
        .map(
          (row) =>
            '<row>' +
            row
              .map((cell) => '<c t="inlineStr"><is><t xml:space="preserve">' + xml(cell) + '</t></is></c>')
              .join('') +
            '</row>',
        )
        .join('') +
      '</sheetData></worksheet>';
  } else {
    if (images.size) {
      files['[Content_Types].xml'] = files['[Content_Types].xml'].replace(
        '</Types>',
        '<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/></Types>',
      );
      files['word/_rels/document.xml.rels'] = relations(
        [...images.values()]
          .map((img) => {
            files['word/' + img.name] = img.bytes;
            return (
              '<Relationship Id="img' + img.id + '" Type="' + rel + '/image" Target="' + img.name + '"/>'
            );
          })
          .join(''),
      );
    }
    files[path] =
      '<w:document xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:w="' +
      mainNS +
      'wordprocessingml/2006/main"><w:body>' +
      (Array.isArray(content) ? wordPages(content, xml) : markdownBody(content, images)) +
      '</w:body></w:document>';
  }
  return new Blob(
    [
      zipSync(
        Object.fromEntries(
          Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v]),
        ),
      ),
    ],
    { type: 'application/vnd.openxmlformats-officedocument.' + subtype },
  );
}

function markdownBody(content, images) {
  const lines = content.split(/\r?\n/);
  const cells = (line) =>
    line
      ?.trim()
      .match(/^\|(.+)\|$/)?.[1]
      .split(/(?<!\\)\|/)
      .map((v) => v.trim().replaceAll('\\|', '|'));
  const paragraph = (text, bold = false) =>
    '<w:p><w:r>' +
    (bold ? '<w:rPr><w:b/></w:rPr>' : '') +
    '<w:t xml:space="preserve">' +
    xml(text) +
    '</w:t></w:r></w:p>';
  let body = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (images.has(line)) {
      body += drawing(images.get(line));
      continue;
    }
    const header = cells(line),
      divider = cells(lines[i + 1]);
    if (
      header &&
      header.length <= 63 &&
      header.length === divider?.length &&
      divider.every((v) => /^:?-{3,}:?$/.test(v))
    ) {
      const rows = [header];
      i++;
      while (cells(lines[i + 1])?.length === header.length) rows.push(cells(lines[++i]));
      body +=
        '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>' +
        '<w:gridCol/>'.repeat(header.length) +
        '</w:tblGrid>' +
        rows
          .map(
            (row, n) =>
              '<w:tr>' + row.map((v) => '<w:tc>' + paragraph(v, n === 0) + '</w:tc>').join('') + '</w:tr>',
          )
          .join('') +
        '</w:tbl>';
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+/);
    if (heading)
      body +=
        '<w:p><w:pPr><w:pStyle w:val="Heading' +
        heading[1].length +
        '"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>' +
        xml(line.slice(heading[0].length)) +
        '</w:t></w:r></w:p>';
    else body += paragraph(line);
  }
  return body + '<w:sectPr/>';
}

const elements = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
function parse(files, path) {
  if (!files.has(path)) throw Error('文档缺少所选内容');
  const doc = new DOMParser().parseFromString(strFromU8(files.get(path)), 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('无效的 XML');
  return doc;
}

export function extractDoc(files, images) {
  const body = elements(parse(files, 'word/document.xml'), 'body')[0];
  const relationships = 'word/_rels/document.xml.rels';
  const media = new Map();
  if (images && files.has(relationships)) {
    for (const link of elements(parse(files, relationships), 'Relationship')) {
      const target = link.getAttribute('Target') || '';
      if (!link.getAttribute('Type')?.endsWith('/image') || link.getAttribute('TargetMode') === 'External')
        continue;
      const path = target.startsWith('/') ? target.slice(1) : 'word/' + target;
      if (/^word\/media\/[^/\\]+$/i.test(path)) media.set(link.getAttribute('Id'), path);
    }
  }
  function picture(id) {
    if (!images) return '';
    const path = media.get(id),
      bytes = files.get(path);
    const suffix = path?.match(/\.(png|jpe?g|gif|webp)$/i)?.[1].toLowerCase();
    if (!bytes || !suffix) return '[图片格式不支持或文件缺失]';
    if (!images.has(path))
      images.set(path, { name: 'media/image-' + (images.size + 1) + '.' + suffix, bytes });
    return '![图片](' + images.get(path).name + ')';
  }
  function text(node) {
    let value = '';
    for (const el of node.getElementsByTagName('*')) {
      if (el.localName === 't') value += el.textContent;
      if (el.localName === 'tab' && el.parentElement?.localName === 'r') value += '\t';
      if (el.localName === 'br') value += '\n';
      if (el.localName === 'blip') value += picture(el.getAttributeNS(rel, 'embed'));
      if (el.localName === 'imagedata') value += picture(el.getAttributeNS(rel, 'id'));
    }
    return value;
  }
  const out = [];
  for (const node of body.children) {
    if (node.localName === 'tbl') {
      if (elements(node, 'tblCaption')[0]?.getAttribute('w:val') === 'Meridian figure') {
        for (const cell of elements(node, 'tc')) {
          for (const paragraph of elements(cell, 'p')) {
            const value = text(paragraph);
            if (value) out.push(value);
          }
        }
        continue;
      }
      const rows = elements(node, 'tr').map((row) =>
        elements(row, 'tc').map((cell) => text(cell).replaceAll('\n', ' ').replaceAll('|', '\\|')),
      );
      if (rows.length) {
        rows.splice(
          1,
          0,
          rows[0].map(() => '---'),
        );
        out.push(rows.map((row) => '| ' + row.join(' | ') + ' |').join('\n'));
      }
    } else {
      const style = elements(node, 'pStyle')[0]?.getAttribute('w:val') || '';
      const level = Number(style.match(/^Heading([1-6])$/i)?.[1]);
      const content = text(node);
      if (content) out.push((level ? '#'.repeat(level) + ' ' : '') + content);
    }
  }
  return out.join('\n\n');
}

function spreadsheet(files, o) {
  const sheets = elements(parse(files, 'xl/workbook.xml'), 'sheet');
  const sheet = sheets[Number(o.sheet || 1) - 1];
  if (!sheet) throw Error('工作表编号无效，共 ' + sheets.length + ' 张');
  const link = elements(parse(files, 'xl/_rels/workbook.xml.rels'), 'Relationship').find(
    (x) => x.getAttribute('Id') === sheet.getAttributeNS(rel, 'id'),
  );
  const target = link?.getAttribute('Target') || '';
  const source = parse(files, target.startsWith('/') ? target.slice(1) : 'xl/' + target);
  const strings = files.has('xl/sharedStrings.xml')
    ? elements(parse(files, 'xl/sharedStrings.xml'), 'si').map((si) => si.textContent)
    : [];
  const rows = [];
  let columns = 0;
  for (const row of elements(source, 'row')) {
    const values = [];
    const index = Number(row.getAttribute('r') || rows.length + 1);
    if (!Number.isInteger(index) || index <= rows.length || index > 50000)
      throw Error('行号无效或超过 5 万行');
    while (rows.length < index - 1) rows.push([]);
    for (const cell of elements(row, 'c')) {
      const pos = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
      const col = pos ? [...pos].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : values.length;
      if (col >= 1000) throw Error('最多 1000 列');
      const value = elements(cell, 'v')[0]?.textContent || '';
      const type = cell.getAttribute('t');
      const formula = elements(cell, 'f')[0];
      values[col] =
        formula && o.formulas
          ? '=' + formula.textContent
          : type === 's'
            ? strings[Number(value)]
            : type === 'inlineStr'
              ? elements(cell, 'is')[0]?.textContent
              : value;
    }
    columns = Math.max(columns, values.length);
    if (index * columns > 500000) throw Error('表格超过 50 万个单元格');
    rows.push(values);
  }
  for (const row of rows) row.length = columns;
  return (
    '\uFEFF' + Papa.unparse(rows, { escapeFormulae: /^[\s]*[=+@-]|^[\t\r]/, delimiter: o.delimiter || ',' })
  );
}

async function textPDF(text, o, check, images) {
  const doc = await PDFDocument.create();
  const landscape = o.paper === 'landscape';
  const w = landscape ? 1684 : 1190,
    h = landscape ? 1190 : 1684;
  const margin = Math.max(32, (o.margin ?? 36) * 2);
  let c, ctx, y;
  const start = () => {
    c = canvas(w, h);
    ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#182a3a';
    ctx.textBaseline = 'top';
    y = margin;
  };
  const finish = async () => {
    check();
    if (doc.getPageCount() >= 300) throw Error('超过 300 页');
    if (o.numbers) {
      ctx.font = '22px sans-serif';
      ctx.fillText(String(doc.getPageCount() + 1), w / 2, h - 32);
    }
    await appendImage(doc, c, { paper: landscape ? 'landscape' : 'a4', format: 'png', margin: 0 });
    c.width = 0;
  };
  start();
  for (const paragraph of text.split(/\r?\n/)) {
    if (images.has(paragraph)) {
      const { bytes, width, height } = images.get(paragraph);
      const ratio = Math.min((w - margin * 2) / width, (h - margin * 2) / height, 2);
      if (y + height * ratio > h - margin && y > margin) {
        await finish();
        start();
      }
      const img = await createImageBitmap(new Blob([bytes]));
      ctx.drawImage(img, margin, y, width * ratio, height * ratio);
      img.close();
      y += height * ratio + 12;
      continue;
    }
    const font =
      (/^#+ /.test(paragraph) ? 'bold 36px ' : '26px ') +
      (o.offlineFont ? 'MeridianOffline, sans-serif' : 'sans-serif');
    const chars = [...paragraph];
    for (let i = 0; i < Math.max(1, chars.length); ) {
      if (y > h - margin - 48) {
        await finish();
        start();
      }
      ctx.font = font;
      let n = Math.min(100, chars.length - i);
      while (n > 1 && ctx.measureText(chars.slice(i, i + n).join('')).width > w - margin * 2) n -= 1;
      ctx.fillText(chars.slice(i, i + n).join(''), margin, y);
      y += 45;
      i += Math.max(1, n);
    }
  }
  await finish();
  return pdfBlob(doc);
}

export async function convert(file, action, o, check) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (action === 'extract-document' || action === 'export-table') {
    const tables = action === 'export-table';
    const files = readPackage(bytes, tables ? 'xlsx' : 'docx');
    if (tables) return new Blob([spreadsheet(files, o)], { type: 'text/csv' });
    const pictures = o.textOnly ? null : new Map();
    const md = extractDoc(files, pictures);
    if (pictures?.size) {
      const entries = { 'document.md': strToU8(md) };
      for (const { name, bytes } of pictures.values()) entries[name] = bytes;
      return new Blob([zipSync(entries, { level: 0 })], { type: 'application/zip' });
    }
    return new Blob([md], { type: 'text/markdown' });
  }
  if (bytes.length > 4 * 1024 * 1024) throw Error('文本超过 4 MiB，请拆分');
  let text = new TextDecoder(o.encoding || 'utf-8', { fatal: true }).decode(bytes);
  if (action === 'import-table') {
    const parsed = Papa.parse(text, { delimiter: o.delimiter || ',', skipEmptyLines: true });
    if (
      parsed.errors.length ||
      !parsed.data.length ||
      parsed.data.length > 50000 ||
      parsed.data.some((row) => row.length > 1000)
    )
      throw Error('请检查 CSV 的引号、分隔符和行列数量');
    return o.format === 'json'
      ? new Blob([JSON.stringify(parsed.data, null, 2)], { type: 'application/json' })
      : officePackage(parsed.data, true);
  }
  let images = new Map();
  if (file.note?.richText && o.format !== 'txt') ({ images, text } = await noteExport(file.note));
  if (o.format === 'pdf') return textPDF(text, o, check, images);
  if (o.format === 'docx') return officePackage(text, false, images);
  if (o.format === 'md' && images.size) {
    const entries = { 'note.md': strToU8(text) };
    for (const { name, bytes } of images.values()) entries[name] = bytes;
    return new Blob([zipSync(entries)], { type: 'application/zip' });
  }
  return new Blob([text], { type: o.format === 'md' ? 'text/markdown' : 'text/plain' });
}
