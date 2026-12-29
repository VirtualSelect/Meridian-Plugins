import { zipSync } from 'fflate';
import { mapCSV, mapHTML, mapText } from './text.mjs';
import { mapOffice } from './openxml.mjs';
import { mapPages } from './pages.mjs';
import { reflow } from './render.mjs';
import { distinguishSections } from './selection.mjs';

export { selectSegments, trialPages } from './selection.mjs';

const office = ['docx', 'xlsx', 'pptx'];
const images = ['jpg', 'png'];
const input = ['txt', 'md', 'csv', 'html', 'pdf', ...images, ...office];
const output = ['original', 'txt', 'md', 'docx', 'xlsx', 'pdf', 'png', 'jpg', 'zip'];
const limit = 25 * 1024 * 1024;
const safeName = value => value.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '') || 'document';

function checker(signal, progress) {
  return (done, total) => {
    signal?.throwIfAborted();
    if (done != null) progress?.(done, total);
    signal?.throwIfAborted();
  };
}

export async function analyze(file, options = {}, signal = new AbortController().signal, progress) {
  const check = checker(signal, progress);
  check(0, 1);
  if (!(file instanceof Blob) || !file.name || !file.size || file.size > limit)
    throw Error('请使用非空文件，单件最多 25 MiB');
  const format = file.name.split('.').at(-1).toLowerCase()
    .replace(/^jpeg$/, 'jpg').replace(/^markdown$/, 'md').replace(/^htm$/, 'html');
  if (!input.includes(format)) throw Error('请先将文件另存为受支持的文档、文字或图片格式');
  const segments = [], keys = new Set(), warnings = new Set();
  let chars = 0;
  const warn = s => warnings.add(s);
  const sections = new Map();
  const visit = (s, heading) => {
    check();
    if (keys.has(s.id)) throw Error('文档位置重复，请核对文件结构');
    if (segments.length >= 20000 || (chars += s.text.length) > 1000000 || s.text.length > 65536)
      throw Error('一次最多 2 万段、100 万字，单段最多 65536 字。请拆分文件。');
    keys.add(s.id);
    segments.push(s);
    if (s.section) {
      if (!sections.has(s.section)) sections.set(s.section, new Map());
      const occurrences = sections.get(s.section);
      if (!occurrences.has(heading)) occurrences.set(heading, { start: segments.length, rows: [] });
      occurrences.get(heading).rows.push(s);
    }
  };
  let pageCount;
  if (format === 'pdf' || images.includes(format)) {
    ({ pageCount } = await mapPages(file, format, options, signal, check, visit, warn));
  } else {
    if (!office.includes(format) && file.size > 8 * 1024 * 1024)
      throw Error('文本类文件超过 8 MiB，请拆分后处理');
    const bytes = new Uint8Array(await file.arrayBuffer());
    check();
    if (office.includes(format)) ({ pageCount } = mapOffice(bytes, format, visit, warn));
    else if (format === 'html') {
      mapHTML(bytes, visit);
      warn('HTML 仅提取静态文字与标题，无法判断样式隐藏。请核对范围。原格式将重排成无链接静态页面。');
    } else if (format === 'csv') {
      mapCSV(bytes, visit);
      warn('CSV 导出会规范引号并转义可能触发公式的值。');
    } else {
      ({ pageCount } = mapText(bytes, format, visit));
      if (format === 'md') warn('围栏代码、行内代码和常见链接目标保留在原格式中。请核对复杂 Markdown 标记。');
    }
  }
  distinguishSections(sections);
  if (!segments.length) warn('没有可翻译的文字，请检查源文件、页码和文字识别许可。');
  check(1, 1);
  return { name: file.name, format, source: file, segments, pageCount, warnings: [...warnings] };
}

async function original(doc, values, layout, warn, check) {
  if (!(doc.source instanceof Blob)) throw Error('请在持有原件的设备重新打开文档');
  const bytes = new Uint8Array(await doc.source.arrayBuffer());
  check();
  let i = 0;
  const conflict = () => { throw Error('原件与段落版本不一致，请重新分析后核对译文'); };
  const visit = s => {
    const old = doc.segments[i++];
    if (!old || old.id !== s.id || old.text !== s.text || old.sheet !== s.sheet) conflict();
    return values.get(s.id);
  };
  let blob;
  if (office.includes(doc.format)) blob = mapOffice(bytes, doc.format, visit, warn, layout);
  else if (doc.format === 'html') blob = new Blob([mapHTML(bytes, visit)], { type: 'text/html' });
  else if (doc.format === 'csv') blob = new Blob([mapCSV(bytes, visit)], { type: 'text/csv' });
  else {
    const { output } = mapText(bytes, doc.format, visit);
    blob = new Blob([output], { type: doc.format === 'md' ? 'text/markdown' : 'text/plain' });
  }
  if (i !== doc.segments.length) conflict();
  return blob;
}

async function together(doc, target, name, check) {
  const files = {
    ['original/' + safeName(doc.name)]: new Uint8Array(await doc.source.arrayBuffer()),
    ['translated/' + name]: new Uint8Array(await target.arrayBuffer()),
  };
  check();
  return new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' });
}

// No engine or network access on export. Each original-format export starts
// from the read-only File, never from an earlier translation or another device.
export async function exportDocument(doc, translations, options = {}, signal, progress) {
  const check = checker(signal, progress);
  check(0, 1);
  const { format = 'original', layout = 'target' } = options;
  if (!output.includes(format) || !['target', 'parallel', 'stacked', 'sheets'].includes(layout))
    throw Error('不支持此导出格式或布局');
  if (!input.includes(doc.format) || !doc.segments.length) throw Error('请先分析含文字的文档');
  if (!(translations instanceof Map)) throw Error('缺少按段落编号对应的译文');
  const requiresSource = format === 'original' || format === 'zip';
  if (requiresSource && !(doc.source instanceof Blob)) throw Error('请在持有原件的设备重新打开文档');
  let ext = requiresSource ? doc.format : format;
  if (layout === 'sheets' && (doc.format !== 'xlsx' || ext !== 'xlsx'))
    throw Error('原文与译文分表仅适用于 XLSX 原件和 XLSX 输出');
  if (layout !== 'target' && ['csv', 'pptx', 'html'].includes(ext))
    throw Error('CSV、PPTX 和 HTML 原格式仅支持译文。双语对照请选择 Word、Excel、PDF 或文字导出。');
  const warnings = new Set(doc.warnings);
  const warn = text => warnings.add(text);
  const values = new Map();
  let size = 0;
  for (const s of doc.segments) {
    const value = translations.get(s.id);
    if (typeof value !== 'string' || !value.trim()) continue;
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw Error('译文含非法控制字符，请校对后重试');
    if ((size += value.length) > 3000000 || value.length > 131072) throw Error('译文过长，请分批导出');
    values.set(s.id, value);
  }
  if (values.size < doc.segments.length) warn('有 ' + (doc.segments.length - values.size) + ' 段未译或未选，已保留原文。');
  let result;
  // On a receiving device TXT is a container for authorized rows, not an original file.
  const textCopy = format === 'txt' && doc.format === 'txt' && !doc.source;
  if (!textCopy && ext === doc.format && !['pdf', ...images].includes(ext) && ['target', 'sheets'].includes(layout)) {
    result = await original(doc, values, layout, warn, check);
  } else {
    warn('按可译文字重排，不含原稿图像、公式、代码块等未提取内容，请核对遗漏与溢出。');
    if (ext === 'pdf') warn('PDF 为重排后的图片页，不含可搜索文字层。');
    result = await reflow(doc.segments, values, layout, ext, check);
    if (result.type === 'application/zip') ext = 'zip';
  }
  check();
  const base = safeName(doc.name.replace(/\.[^.]+$/, ''));
  if (format === 'zip') {
    result = await together(doc, result, base + '-translated.' + ext, check);
    ext = 'zip';
  }
  if (result.size > 64 * 1024 * 1024) throw Error('导出文件超过 64 MiB，请分批处理');
  check(1, 1);
  const file = new File([result], base + '-translated.' + ext, { type: result.type });
  file.warnings = [...warnings];
  return file;
}
