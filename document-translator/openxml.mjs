import { strToU8, zipSync } from 'fflate';
import { readPackage } from '../document-converter/archive.mjs';
import { address, columnName } from './selection.mjs';

const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
const child = (node, tag) => [...node.children].find(c => c.localName === tag);
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const attr = (node, name) => [...node.attributes].find(a => a.localName === name)?.value;
const encode = node => strToU8(new XMLSerializer().serializeToString(node));
const decode = data => new TextDecoder('utf-8', { fatal: true }).decode(data);
const mimes = { xlsx: 'spreadsheetml.sheet', docx: 'wordprocessingml.document', pptx: 'presentationml.presentation' };

function parse(files, path) {
  if (!files.has(path)) throw Error('文档中缺少 ' + path);
  const xml = new DOMParser().parseFromString(decode(files.get(path)), 'application/xml');
  if (xml.getElementsByTagName('parsererror').length) throw Error('文档 XML 结构有误');
  return xml;
}

function checkParts(files) {
  const unsafe = () => { throw Error('请移除宏、外链、签名、外部数据及活动内容后重试'); };
  const names = new Set();
  for (const [path, data] of files) {
    if (names.has(path.toLowerCase()) || /(?:^|\/)(?:_xmlsignatures|macrosheets|queryTables|connections\.xml|customUI|ctrlProps)(?:\/|$)|\.(?:bin|exe|vbs|js|html?|mht|xsl)$|[%:]/i.test(path)) unsafe();
    names.add(path.toLowerCase());
    if (/\.rels$/i.test(path)) {
      for (const link of all(parse(files, path), 'Relationship')) {
        if (/external/i.test(attr(link, 'TargetMode')) || /[:\\%]|^\/\//.test(attr(link, 'Target'))
          || /externalLink|oleObject|attachedTemplate|aFChunk|activeX|vbaProject|digital-signature/i.test(attr(link, 'Type'))) unsafe();
      }
    }
    if (/\.xml$/i.test(path) && /macroEnabled|macrosheet|vbaProject|altChunk|oleObject|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE/i.test(decode(data))) unsafe();
  }
}

function members(files, root, group, tag, type) {
  const path = root + '/' + group + '.xml';
  const main = parse(files, path);
  const relPath = root + '/_rels/' + group + '.xml.rels';
  const links = parse(files, relPath);
  const targets = new Map(all(links, 'Relationship').map(link => [link.getAttribute('Id'), link.getAttribute('Target')]));
  const seen = new Set();
  const entries = all(main, tag).map((node, index) => {
    const id = node.getAttributeNS(rel, 'id') || [...node.attributes].find(a => a.localName === 'id' && a.namespaceURI)?.value;
    const target = targets.get(id);
    const path = target?.startsWith('/') ? target.slice(1) : root + '/' + target;
    if (!path.startsWith(root + '/' + type + '/') || !files.has(path) || seen.has(path))
      throw Error('工作表或幻灯片引用损坏，暂不支持特殊类型');
    seen.add(path);
    return { node, index, path };
  });
  if (!entries.length || entries.length > 300) throw Error('请使用 1 至 300 张工作表或幻灯片');
  return { path, main, relPath, links, entries };
}

function setRunText(node, text) {
  node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  node.textContent = text;
}

// Keep adjacent equal-format runs together, but never move translated text
// across a hyperlink, bookmark, drawing or style boundary.
function wordGroups(runs) {
  const groups = [];
  let previous, style;
  for (const t of runs) {
    const run = t.parentElement;
    const props = child(run, 'rPr');
    const adjacent = previous && (previous.nextElementSibling === t ||
      (previous.parentElement.nextElementSibling === run && !previous.nextElementSibling &&
        (!t.previousElementSibling || t.previousElementSibling === props)));
    if (!adjacent || !(style === props || style?.isEqualNode(props))) groups.push([]);
    groups.at(-1).push(t);
    previous = t;
    style = props;
  }
  return groups;
}

const concealed = node => ['vanish','webHidden','specVanish'].some(tag =>
  all(node, tag).some(mark => !/^(?:0|off|false)$/i.test(attr(mark, 'val'))));

function hiddenWordStyles(files) {
  if (!files.has('word/styles.xml')) return () => false;
  const styles = parse(files, 'word/styles.xml');
  const hidden = new Set(), basedOn = new Map(), defaults = new Set();
  if (all(styles, 'docDefaults').some(concealed)) return () => true;
  for (const style of all(styles, 'style')) {
    const id = attr(style, 'styleId');
    if (!id) continue;
    if (concealed(style)) hidden.add(id);
    if (/^(?:1|true|on)$/i.test(attr(style, 'default'))) defaults.add(id);
    const base = child(style, 'basedOn');
    if (base) {
      const name = attr(base, 'val');
      if (!basedOn.has(name)) basedOn.set(name, []);
      basedOn.get(name).push(id);
    }
  }
  // Prefer omission to sending potentially hidden text, even for explicit
  // visibility overrides. Iterating the Set also visits newly added styles.
  for (const id of hidden) {
    if (defaults.has(id)) return () => true;
    for (const derived of basedOn.get(id) || []) hidden.add(derived);
  }
  if (!hidden.size) return () => false;
  const usesHidden = node => hidden.has(attr(node, 'val'));
  return p => {
    const table = p.closest('*|tbl');
    const props = table && child(table, 'tblPr');
    return all(p, 'pStyle').some(usesHidden) || all(p, 'rStyle').some(usesHidden) ||
      (props && all(props, 'tblStyle').some(usesHidden));
  };
}

function revisedParagraph(p) {
  if (p.closest('*|ins, *|del, *|moveFrom, *|moveTo, *|txbxContent')) return true;
  const row = p.closest('*|tr'), rowProps = row && child(row, 'trPr');
  if (rowProps && (child(rowProps, 'ins') || child(rowProps, 'del'))) return true;
  return ['moveFrom','moveTo','delText','rPrChange','pPrChange'].some(tag => all(p, tag).length);
}

function paragraphs(xml, page, visit, warn, hidden) {
  const ns = page ? 'http://schemas.openxmlformats.org/drawingml/2006/main' : xml.documentElement.namespaceURI;
  const list = [...xml.getElementsByTagNameNS(ns, 'p')];
  let section, headingParagraph, field = 0;
  for (const [i, p] of list.entries()) {
    const marks = all(p, 'fldChar');
    const inField = field || marks.length;
    for (const mark of marks) {
      if (attr(mark, 'fldCharType') === 'begin') field++;
      if (attr(mark, 'fldCharType') === 'end') field = Math.max(0, field - 1);
    }
    if (inField || (!page && (revisedParagraph(p) || concealed(p) || hidden(p))) ||
      ['p', 'fld', 'fldSimple', 'instrText', 'del', 'ins', 'br', 'tab'].some(tag => all(p, tag).length)) {
      warn('已保留含字段、修订、隐藏文字、文本框、制表符或手动换行的复杂段落，请核对漏译。');
      continue;
    }
    const runs = [...p.getElementsByTagNameNS(ns, 't')];
    const text = runs.map(t => t.textContent).join('');
    if (!/\p{L}/u.test(text)) continue;
    const style = all(p, 'pStyle')[0];
    if (style && /^(?:heading|title|标题)/i.test(attr(style, 'val'))) {
      section = text.trim();
      headingParagraph = i + 1;
    }
    const prefix = page ? '第 ' + page + ' 张 · ' : '';
    const table = p.closest('*|tc');
    const groups = page ? [runs] : wordGroups(runs);
    const split = groups.length > 1;
    if (split) warn('已按样式或链接边界分段，保留原格式中的位置。请校对上下文、语序、空格和重排后的分行。');
    if (page && runs.length > 1) warn('幻灯片多样式段落的译文使用首个文字样式。请检查表格和文字溢出。');
    for (const [j, group] of groups.entries()) {
      const source = group.map(t => t.textContent).join('');
      if (!/\p{L}/u.test(source)) continue;
      const value = visit({ id: 'p' + (page || 0) + '.' + (i + 1) + (split ? '.' + (j + 1) : ''),
        text: source, page, section, location: prefix + (table ? '表格 · ' : '') + '第 ' + (i + 1) + ' 段' +
          (split ? ' · 片段 ' + (j + 1) : '') }, headingParagraph);
      if (value == null || value === source) continue;
      const replacement = split ? source.match(/^\s*/)[0] + value.trim() + source.match(/\s*$/)[0] : value;
      setRunText(group[0], replacement);
      for (const run of group.slice(1)) run.textContent = '';
    }
  }
}

function sheetText(cell, shared) {
  const type = cell.getAttribute('t');
  if (type === 's') {
    const key = child(cell, 'v')?.textContent;
    if (!/^\d+$/.test(key) || shared[key] == null) throw Error('单元格共享文本引用无效');
    return shared[key];
  }
  if (type === 'inlineStr' && child(cell, 'is')) return richString(child(cell, 'is'));
  if (type === 'str') return child(cell, 'v')?.textContent;
}

function richString(item) {
  return [...item.children].map(run => run.localName === 't' ? run.textContent
    : run.localName === 'r' ? child(run, 't')?.textContent : '').join('');
}

// Track the last covered row per column rather than expanding a multi-million
// cell merge. Formula ranges can contain cached string results without <f>.
function coveredCells(xml, warn) {
  const ranges = [];
  for (const node of [...all(xml, 'mergeCell'), ...all(xml, 'f').filter(f => f.hasAttribute('ref'))]) {
    const ref = node.getAttribute('ref')?.replaceAll('$', '').split(':');
    if (!ref || ref.length > 2) throw Error('单元格合并或公式范围无效');
    const start = address(ref[0]), end = address(ref.at(-1));
    if (start.col > end.col || start.row > end.row) throw Error('单元格合并或公式范围无效');
    const merge = node.localName === 'mergeCell';
    if (merge) warn('合并区域仅处理左上角单元格。请按左上角地址选区。');
    ranges.push({ start, end, merge });
  }
  ranges.sort((a, b) => a.start.row - b.start.row);
  const last = new Uint32Array(16385);
  let index = 0;
  return row => {
    const anchors = new Set();
    while (index < ranges.length && ranges[index].start.row <= row) {
      const { start, end, merge } = ranges[index++];
      if (end.row < row) continue;
      for (let col = start.col; col <= end.col; col++) {
        if (last[col] >= row) throw Error('单元格合并或公式范围重叠，请核对原件');
        last[col] = end.row;
      }
      if (merge && start.row === row) anchors.add(start.col);
    }
    return col => last[col] >= row && !anchors.has(col);
  };
}

const flag = value => /^(1|true)$/i.test(value);
const zero = (node, key) => node?.hasAttribute(key) && Number(node.getAttribute(key)) === 0;

function translateSheet(xml, sheet, index, shared, visit, warn, hidden, separate) {
  const ids = new Set();
  const hiddenCols = new Set();
  const coveredRow = coveredCells(xml, warn);
  const format = child(xml.documentElement, 'sheetFormatPr');
  const zeroHeight = flag(format?.getAttribute('zeroHeight')) || zero(format, 'defaultRowHeight');
  for (const column of all(xml, 'col')) {
    if (!flag(column.getAttribute('hidden')) && !zero(column, 'width')) continue;
    const low = Number(column.getAttribute('min')), high = Number(column.getAttribute('max'));
    if (!Number.isInteger(low) || !Number.isInteger(high) || low < 1 || high > 16384 || high < low)
      throw Error('隐藏列范围无效');
    for (let i = low; i <= high; i++) hiddenCols.add(i);
  }
  let row = 0, changed = false;
  for (const r of all(xml, 'row')) {
    const next = r.hasAttribute('r') ? Number(r.getAttribute('r')) : row + 1;
    if (!Number.isInteger(next) || next <= row || next > 1048576) throw Error('工作表行号无效或顺序异常');
    row = next;
    const covered = coveredRow(row);
    const hiddenRow = zero(r, 'ht') || (r.hasAttribute('hidden') ? flag(r.getAttribute('hidden')) :
      zeroHeight && !r.hasAttribute('ht'));
    let col = 0;
    for (const c of [...r.children].filter(c => c.localName === 'c')) {
      const cell = c.getAttribute('r') || columnName(col + 1) + row;
      const pos = address(cell);
      if (pos.row !== row || ids.has(cell)) throw Error('单元格地址冲突');
      col = pos.col;
      ids.add(cell);
      const formula = child(c, 'f');
      if (formula) {
        if (/[|]|\[[^\]]+\][^!]*!|\b(?:WEBSERVICE|HYPERLINK|RTD|CALL|REGISTER|DDE|EXEC|SQL\.REQUEST|IMAGE)\s*\(/i.test(formula.textContent))
          throw Error('请先移除外部数据或活动公式');
        warn('公式、数字和日期值保留原样，不计算或翻译。');
        continue;
      }
      if (hidden || hiddenCols.has(col) || hiddenRow) {
        warn('隐藏工作表与隐藏行列不翻译。完整文件仍含隐藏数据，请核对接收范围。');
        continue;
      }
      if (covered(col)) continue;
      const text = sheetText(c, shared);
      if (!text || !/\p{L}/u.test(text)) continue;
      const value = visit({ id: 's' + (index + 1) + '.' + cell, text, sheet, cell, location: sheet + ' · ' + cell });
      if (value == null) continue;
      if (value === text) {
        if (separate) changed = true;
        continue;
      }
      if (value.length > 32767) throw Error(sheet + ' · ' + cell + ' 的译文超过 Excel 单元格上限');
      changed = true;
      c.setAttribute('t', 'inlineStr');
      child(c, 'v')?.remove();
      child(c, 'is')?.remove();
      const inline = xml.createElementNS(c.namespaceURI, 'is');
      const t = xml.createElementNS(c.namespaceURI, 't');
      setRunText(t, value);
      inline.append(t);
      c.insertBefore(inline, c.firstChild);
    }
  }
  return changed;
}

function duplicateSheet(files, book, types, entry, xml) {
  // New worksheets contain cell data and formatting only. No duplicated drawing,
  // table, print or external relationships. Existing sheets and IDs stay untouched.
  const { main, links } = book;
  const sheet = entry.node.cloneNode(false);
  const names = new Set(all(main, 'sheet').map(s => s.getAttribute('name').toLowerCase()));
  const id = Math.max(...all(main, 'sheet').map(s => Number(attr(s, 'sheetId')))) + 1;
  const base = sheet.getAttribute('name').slice(0, 24).replace(/[\ud800-\udbff]$/, '');
  let name = base + '·译文';
  for (let n = 2; names.has(name.toLowerCase()); n++) name = base + '·译文' + n;
  const relID = 'translatedSheet' + id;
  const path = 'xl/worksheets/translated' + id + '.xml';
  if (!Number.isSafeInteger(id) || files.has(path) || all(links, 'Relationship').some(n => attr(n, 'Id') === relID))
    throw Error('译文工作表标识冲突，请改用仅译文导出');
  sheet.setAttribute('name', name);
  sheet.setAttribute('sheetId', id);
  sheet.setAttributeNS(rel, 'r:id', relID);
  entry.node.parentNode.append(sheet);
  const link = links.createElementNS(links.documentElement.namespaceURI, 'Relationship');
  link.setAttribute('Id', relID);
  link.setAttribute('Type', rel + '/worksheet');
  link.setAttribute('Target', path.slice(3));
  links.documentElement.append(link);
  const override = types.createElementNS(types.documentElement.namespaceURI, 'Override');
  override.setAttribute('PartName', '/' + path);
  override.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml');
  types.documentElement.append(override);
  const keep = ['dimension', 'sheetFormatPr', 'cols', 'sheetData', 'mergeCells', 'pageMargins'];
  for (const n of [...xml.documentElement.children]) if (!keep.includes(n.localName)) n.remove();
  for (const ext of all(xml, 'extLst')) ext.remove();
  for (const a of [...xml.documentElement.attributes]) if (a.localName === 'uid') xml.documentElement.removeAttributeNode(a);
  files.set(path, encode(xml));
}

function workbook(files, separate, visit, warn) {
  const book = members(files, 'xl', 'workbook', 'sheet', 'worksheets');
  const types = parse(files, '[Content_Types].xml');
  const shared = files.has('xl/sharedStrings.xml') ? all(parse(files, 'xl/sharedStrings.xml'), 'si').map(richString) : [];
  for (const entry of book.entries) {
    const { node, path, index } = entry;
    const xml = parse(files, path);
    const hidden = ['hidden', 'veryHidden'].includes(node.getAttribute('state'));
    if (!translateSheet(xml, node.getAttribute('name'), index, shared, visit, warn, hidden, separate)) continue;
    if (separate) duplicateSheet(files, book, types, entry, xml);
    else files.set(path, encode(xml));
  }
  if (separate) {
    warn('只为已有译文的工作表追加译表，含未选和隐藏行列。跨表引用仍指向原表，公式缓存未重算。图表、链接、批注与扩展仅保留在原表。');
    files.set(book.path, encode(book.main));
    files.set(book.relPath, encode(book.links));
    files.set('[Content_Types].xml', encode(types));
  }
  warn('保留原工作表样式，富文本单元格译文改为纯文本，请核对行高、列宽和溢出。');
}

export function mapOffice(bytes, format, visit, warn, layout) {
  const files = readPackage(bytes, format);
  checkParts(files);
  let pageCount;
  if (format === 'docx') {
    const path = 'word/document.xml';
    const xml = parse(files, path);
    paragraphs(xml, undefined, visit, warn, hiddenWordStyles(files));
    warn('仅翻译正文和表格文字。页眉、页脚、脚注和图中文字未处理。');
    if (layout) files.set(path, encode(xml));
  } else if (format === 'xlsx') {
    workbook(files, layout === 'sheets', visit, warn);
  } else {
    const { entries } = members(files, 'ppt', 'presentation', 'sldId', 'slides');
    pageCount = entries.length;
    for (const { path, index } of entries) {
      const xml = parse(files, path);
      paragraphs(xml, index + 1, visit, warn);
      if (layout) files.set(path, encode(xml));
    }
    warn('仅翻译幻灯片中的文本段落。请核对文字溢出，备注、母版、图表与图片未处理。');
  }
  if (!layout) return { pageCount };
  return new Blob([zipSync(Object.fromEntries(files))], { type: 'application/vnd.openxmlformats-officedocument.' + mimes[format] });
}
