import Papa from 'papaparse';
import { columnName } from './selection.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function decode(bytes) {
  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    throw Error('请将文本另存为 UTF-8 后导入');
  }
  if (/[\0-\x08\x0b\x0e-\x1f]/.test(text)) throw Error('请使用 UTF-8 纯文本文件');
  return text;
}

// A destination can include escaped and balanced parentheses. Stop a malformed
// one at the next word boundary instead of swallowing the rest of the line.
function destinationEnd(line, start) {
  let depth = 1;
  while (start < line.length && /\s/.test(line[start])) start++;
  if (line[start] === '<') {
    const bracketed = /^<(?:\\.|[^<>\\])*>/.exec(line.slice(start));
    if (bracketed) start += bracketed[0].length;
  }
  for (let i = start; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') { i++; continue; }
    if (c === '(') depth++;
    if (c === ')' && --depth === 0) return i + 1;
    if (/\s/.test(c)) {
      if (depth !== 1) return i;
      const title = /^\s+(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))\s*)?\)/.exec(line.slice(i));
      return title ? i + title[0].length : i;
    }
  }
  return line.length;
}

// Keep the separator after a bare URL even if the translation engine trims it.
const bareURL = /(?:https?:\/\/|www\.)[^\s<>"|\x60，。！？；、：…“”‘’「」【】（）《》〈〉]+[，。！？；、：…“”‘’「」【】（）《》〈〉]*/;
const markup = /\x60{2}.*?\x60{2}|\x60[^\x60]*\x60|!\[[^\[\]]*\]\(|\]\(|\]\[[^\[\]]*\]|\[|<[^<>]+>|\|/;
function inlineParts(line, md) {
  const delimiters = new RegExp(md ? markup.source + '|' + bareURL.source : bareURL.source, 'gi');
  const parts = [];
  let start = 0, match;
  while ((match = delimiters.exec(line))) {
    if (md && (match[0] === '](' || match[0].startsWith('!['))) {
      delimiters.lastIndex = destinationEnd(line, delimiters.lastIndex);
    }
    parts.push(line.slice(start, match.index), line.slice(match.index, delimiters.lastIndex));
    start = delimiters.lastIndex;
  }
  parts.push(line.slice(start));
  return parts;
}

const fenceMarker = /^\s*(\x60{3,}|~{3,})(.*)$/;
const referenceKey = label => label.trim().replace(/\s+/g, ' ').toLowerCase();

// Only expand a collapsed label if its original key has a definition. Scan
// first because the definition can follow the link. Ignore code examples.
function referenceKeys(lines) {
  const keys = new Set();
  let fence, blockStart = true;
  for (let i = 0; i < lines.length; i += 2) {
    const raw = lines[i];
    const marker = raw.match(fenceMarker);
    if (fence) {
      if (marker && !marker[2].trim() && marker[1].startsWith(fence)) fence = null;
      continue;
    }
    if (marker) { fence = marker[1]; blockStart = true; continue; }
    const definition = blockStart && /^ {0,3}\[([^\[\]\\]{1,999})\]:[ \t]*(<[^<>]*>|[^\s<>]+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/.exec(raw);
    // The appended close must be the matching one, even for paths with
    // parentheses. A trailing sentinel distinguishes an unterminated destination.
    if (definition && destinationEnd(definition[2] + ')x', 0) !== definition[2].length + 1) {
      blockStart = false;
      continue;
    }
    if (definition) keys.add(referenceKey(definition[1]));
    blockStart = !!definition || !raw.trim() || /^ {0,3}#{1,6}\s/.test(raw);
  }
  return keys;
}

// Preserve the original delimiters, byte order mark, line breaks and fenced code.
// Markup is never injected into the page or used as a resource URL.
export function mapText(bytes, format, visit) {
  const input = decode(bytes);
  let breaks = 0;
  for (const c of input) {
    if ((c === '\r' || c === '\n' || c === '\f') && ++breaks > 200000)
      throw Error('文本行数过多，请拆分后处理');
  }
  const md = format === 'md';
  let fence, section, headingLine, line = 0, page = 1;
  const lines = input.split(/(\r\n|\n|\r|\f)/);
  const references = md && input.includes('][]') ? referenceKeys(lines) : null;
  const output = lines.map((raw, index) => {
    if (index % 2) {
      if (raw === '\f') page++;
      return raw;
    }
    line++;
    if (raw.length > 131072) throw Error('文本单行超过 131072 字，请拆分后处理');
    const marker = md && raw.match(fenceMarker);
    if (fence) {
      if (marker && !marker[2].trim() && marker[1].startsWith(fence)) fence = null;
      return raw;
    }
    if (marker) {
      fence = marker[1];
      return raw;
    }
    if (md && /^(?: {4}|\t|\s*\[[^\]]+\]:)/.test(raw)) return raw;
    const heading = md && raw.match(/^\s*#{1,6}\s+(.+)$/);
    if (heading) {
      section = heading[1].trim();
      headingLine = line;
    }
    const prefix = md ? raw.match(/^\s*(?:#{1,6}|[-*+>]|\d+[.)])\s+/)?.[0] || '' : '';
    return prefix + inlineParts(raw.slice(prefix.length), md).map((part, i, parts) => {
      if (i % 2 || !/\p{L}/u.test(part)) return part;
      const text = md ? part.replace(/^[\s*_~]+|[\s*_~\]]+$/g, '') : part.trim();
      const value = visit({ id: 'l' + line + '.' + i, text, page, section, location: '第 ' + line + ' 行' }, headingLine);
      if (value == null || value === text) return part;
      if (references?.size && parts[i - 1] === '[' && parts[i + 1] === '][]' &&
          !parts[i - 2].endsWith('\\') && references.has(referenceKey(part))) {
        parts[i + 1] = '][' + part + ']';
      }
      return part.replace(text, () => md ? escapeMarkdown(value) : value);
    }).join('');
  }).join('');
  return { output, pageCount: page };
}

export function escapeMarkdown(value) {
  return value.replace(/[\\\x60*_[\]<>|]/g, '\\$&');
}

// Template contents belong to an inert document with no browsing context.
// Nothing from the input is ever mounted, serialized as markup, or fetched.
export function mapHTML(bytes, visit) {
  const owner = document.implementation.createHTMLDocument('');
  const template = owner.createElement('template');
  template.innerHTML = decode(bytes);
  const skip = 'title,script,style,link,meta,base,noscript,template,svg,math,img,picture,video,audio,iframe,frame,object,embed,canvas,form,input,select,textarea,button,code,pre,[hidden],[aria-hidden="true"]';
  for (const node of template.content.querySelectorAll(skip)) node.remove();
  const boundary = /^(?:H[1-6]|ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DIV|FIGCAPTION|FOOTER|HEADER|LI|MAIN|NAV|P|SECTION|TD|TH|TR|TITLE)$/;
  let section, title, headingLine, line = 0, body = '';
  const pieces = [];
  function flush() {
    const text = pieces.join('').replace(/\s+/g, ' ').trim();
    pieces.length = 0;
    if (!text) return;
    const id = 'html.' + (++line);
    const result = visit({ id, text, section, location: '第 ' + line + ' 段' }, headingLine) ?? text;
    const tag = title || 'p';
    const escaped = result.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    body += '<' + tag + '>' + escaped + '</' + tag + '>\n';
  }
  function walk(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) pieces.push(child.data);
      if (child.nodeType !== 1) continue;
      const block = boundary.test(child.nodeName);
      if (block) flush();
      const old = title;
      if (/^H[1-6]$/.test(child.nodeName)) {
        title = child.localName;
        section = child.textContent.replace(/\s+/g, ' ').trim();
        headingLine = line + 1;
      }
      walk(child);
      if (block) flush();
      title = old;
    }
  }
  walk(template.content);
  flush();
  return '<!doctype html><meta charset="utf-8"><title>Translation</title>\n' + body;
}

export function mapCSV(bytes, visit) {
  const raw = decode(bytes);
  const { data, errors, meta } = Papa.parse(raw, { delimitersToGuess: [',', ';', '\t'] });
  if (errors.some(error => error.code !== 'UndetectableDelimiter')) throw Error('CSV 引号或字段格式有误');
  if (data.length > 100000 || data.some(row => row.length > 16384)) throw Error('CSV 行列过多，请拆分文件');
  for (const [i, row] of data.entries()) {
    for (const [j, text] of row.entries()) {
      if (!/\p{L}/u.test(text) || /^\s*[=+@-]/.test(text)) continue;
      const cell = columnName(j + 1) + (i + 1);
      row[j] = visit({ id: 'csv.' + cell, text, cell, sheet: 'CSV', location: 'CSV · ' + cell }) ?? text;
    }
  }
  return (raw.startsWith('\uFEFF') ? '\uFEFF' : '') + Papa.unparse(data, {
    delimiter: meta.delimiter, newline: meta.linebreak, escapeFormulae: /^(?:[\r\t\n]|\s*[=+@-])/,
  });
}
