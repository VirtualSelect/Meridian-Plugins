import { localImage } from './file-system.js';

const base = '/plugin';
const toolbar = ['headings', 'bold', 'italic', 'strike', '|', 'list', 'ordered-list', 'check', 'quote',
  '|', 'line', 'code', 'inline-code', 'link', 'table', 'upload', '|', 'undo', 'redo'];

export function splitHeader(text) {
  const header = text.match(/^---[ \t]*\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\n+|$)/m);
  const prefix = header?.index === 0 ? header[0] : '';
  return { prefix, body: text.slice(prefix.length) };
}

export function headings(text) {
  const items = [];
  let fence;
  const { prefix, body } = splitHeader(text);
  let pos = prefix.length;
  for (const line of body.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = null;
    } else if (marker) fence = marker;
    else {
      const match = /^ {0,3}(#{1,6})[ \t]+(.+)/.exec(line);
      if (match) items.push({ title: match[2].replace(/\s+#+\s*$/, ''), level: match[1].length, pos });
    }
    pos += line.length + 1;
  }
  return items;
}

export function selectSource(input, pos, end = pos) {
  input.focus();
  input.setSelectionRange(pos, end);
  const line = input.value.slice(0, pos).split('\n').length - 1;
  input.scrollTop = Math.max(0, line * parseFloat(input.ownerDocument.defaultView.getComputedStyle(input).lineHeight) - 80);
}

// Keep the stored src relative. Presentation-only CSS must never end up in getValue().
function watchImages(page, doc, preview) {
  const styles = document.createElement('style');
  document.head.append(styles);
  const available = new Map();
  let timer;
  function refresh() {
    for (const image of page.querySelectorAll('img[src]')) {
      const src = image.getAttribute('src');
      if (available.has(src) || /^(data|blob):/.test(src)) continue;
      const resolved = localImage(doc, src).catch(() => null);
      available.set(src, resolved);
      resolved.then(url => {
        if (url && styles.sheet) styles.sheet.insertRule('#' + CSS.escape(page.id) + ' img[src="' + CSS.escape(src) + '"]{content:url("' + url + '")}');
      });
    }
  }
  page.addEventListener('click', async e => {
    const img = e.target.closest('img');
    if (!img) return;
    const src = img.getAttribute('src');
    const data = src?.startsWith('data:image/') ? src : await available.get(src);
    if (data) preview(data);
  });
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 100);
  });
  observer.observe(page, { childList: true, subtree: true, attributeFilter: ['src'] });
  refresh();
  return () => { observer.disconnect(); clearTimeout(timer); styles.remove(); };
}

export function mountEditor(frame, doc, app) {
  const page = frame;
  const initial = doc.text;
  const { prefix, body } = splitHeader(initial);
  const dark = app.dark;
  let initialized = false;
  let initialValue;
  const flush = () => {
    if (!initialized || !frame.isConnected || doc.editor?.frame !== frame) return;
    const value = editor.getValue();
    app.change(doc, value === initialValue ? initial : prefix + value);
  };
  const editor = new window.Vditor(frame, {
    mode: doc.mode, value: body, lang: 'zh_CN', height: '100%', cdn: base, toolbar,
    cache: { enable: false }, tab: '    ', placeholder: '开始编写 Markdown…',
    theme: dark ? 'dark' : 'classic', link: { isOpen: false }, image: { isPreview: false },
    preview: {
      mode: 'both', delay: 180, maxWidth: 848, actions: [], markdown: { sanitize: true },
      theme: { current: dark ? 'dark' : 'light', path: base + '/dist/css/content-theme' },
      hljs: { style: dark ? 'github-dark' : 'github' }, render: { media: { enable: false } },
    },
    upload: { accept: 'image/png,image/jpeg,image/gif,image/webp', multiple: true,
      handler: files => { app.addImages(doc, files); return null; } },
    input: flush,
    after: () => {
      if (!frame.isConnected) return;
      initialValue = editor.getValue();
      initialized = true;
      app.render();
      if (app.active === doc && navigator.userActivation.isActive) editor.focus();
    },
  });
  document.body.classList.toggle('dark', dark);
  const stop = watchImages(page, doc, url => app.showImage(url));
  page.addEventListener('click', event => {
    if (event.target.closest('a')) event.preventDefault();
    const copy = event.target.closest('.vditor-copy');
    if (copy) {
      event.preventDefault();
      event.stopPropagation();
      app.run(() => app.copy(copy.querySelector('textarea').value));
    }
  }, true);
  page.addEventListener('input', e => {
    if (!e.isComposing) queueMicrotask(flush);
  });
  return {
    frame, flush, destroy() { stop(); if (initialized) editor.destroy(); initialized = false; },
    theme(isDark) {
      document.body.classList.toggle('dark', isDark);
      editor.setTheme(isDark ? 'dark' : 'classic', isDark ? 'dark' : 'light',
        isDark ? 'github-dark' : 'github', base + '/dist/css/content-theme');
    },
    insert(markdown) {
      if (!initialized) throw Error('编辑器仍在加载，请稍后再插入图片。');
      editor.insertMD(markdown);
      flush();
    },
    scroll(index, pos) {
      if (doc.mode === 'sv') {
        const source = page.querySelector('.vditor-sv');
        if (source) selectSource(source, Math.max(0, pos - prefix.length));
      }
      const root = page.querySelector(doc.mode === 'sv' ? '.vditor-preview' : '.vditor-' + doc.mode);
      root?.querySelectorAll('h1,h2,h3,h4,h5,h6')[index]?.scrollIntoView({ block: 'start' });
    },
  };
}
