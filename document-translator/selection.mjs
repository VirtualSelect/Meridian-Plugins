import { pages } from '../pdf-tools/index.mjs';

export function columnName(n) {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
}

export function address(value, allowColumn = false) {
  const m = /^([A-Z]{1,3})([1-9]\d{0,6})?$/.exec(value);
  if (!m || (!allowColumn && !m[2])) throw Error('区域示例 A、B:D 或 B2:D9');
  const col = [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const row = Number(m[2] || 0);
  if (row > 1048576 || col > 16384) throw Error('超出工作表范围');
  return { row, col };
}

// Trial limits are physical page slots in document order. A blank page or an
// unrecognized scan still counts. Never infer permission from the next text row.
export function trialPages(doc, options = {}, selected) {
  if (!(doc.pageCount > 1)) return [];
  if (options.pages?.trim()) {
    const chosen = new Set(pages(options.pages, doc.pageCount));
    return [...chosen].sort((a, b) => a - b).slice(0, 2).map(n => n + 1);
  }
  if (!options.parts?.trim() && !options.section) return [1, 2];
  // Without explicit page slots the requested text range sets both bounds.
  // Count a blank second page, even when the next segment is on a later one.
  const rows = selected ?? selectSegments(doc, options);
  if (!rows.length) return [];
  const start = rows[0].page;
  return rows.at(-1).page > start ? [start, start + 1] : [start];
}

// Reserve literal titles before generating any keys, including titles later
// in the document. Display the original segment number used by the reader.
export function distinguishSections(sections) {
  const used = new Set(sections.keys());
  function reserve(base) {
    let value = base;
    for (let n = 2; used.has(value); n++) value = base + ' (' + n + ')';
    used.add(value);
    return value;
  }
  for (const [title, occurrences] of sections) {
    if (occurrences.size < 2) continue;
    for (const { start, rows } of occurrences.values()) {
      const sectionKey = reserve('section-' + start);
      const sectionLabel = reserve(title + ' · 第 ' + start + ' 段');
      for (const row of rows) Object.assign(row, { sectionKey, sectionLabel });
    }
  }
}

export function selectSegments(doc, options = {}) {
  const { sheet, section, range, pages: pageList } = options;
  if (section && doc.segments.some(s => s.section === section && s.sectionKey != null))
    throw Error('存在重名章节，请按原文段号选择具体章节。');
  let allowed, within;
  let start = 1, end = doc.segments.length;
  if (options.parts?.trim()) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(options.parts.trim());
    if (!m) throw Error('请输入原文段号，例如 5 或 1-100');
    start = Number(m[1]);
    end = Number(m[2] || m[1]);
    if (start < 1 || start > end || end > doc.segments.length) throw Error('段号超出原文范围');
  }
  if (pageList?.trim()) {
    const count = doc.pageCount || doc.segments.reduce((n, item) => Math.max(n, item.page || 0), 0);
    allowed = new Set(pages(pageList, count).map(n => n + 1));
  }
  if (range?.trim()) {
    const pieces = range.trim().toUpperCase().split(':');
    if (pieces.length > 2) throw Error('请一次选择一个连续区域');
    const a = address(pieces[0], true), b = address(pieces.at(-1), true);
    if (!a.row !== !b.row || b.col < a.col || b.row < a.row) throw Error('区域示例 A、B:D 或 B2:D9');
    within = cell => {
      const { row, col } = address(cell);
      return col >= a.col && col <= b.col && (!a.row || (row >= a.row && row <= b.row));
    };
  }
  return doc.segments.slice(start - 1, end).filter(s => (!sheet || s.sheet === sheet) && (!section || (s.sectionKey ?? s.section) === section)
    && (!allowed || allowed.has(s.page)) && (!within || s.cell && within(s.cell)));
}
