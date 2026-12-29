import DOMPurify from 'dompurify';
import { download, localImage } from './file-system.js';
import { host, output } from '../../web-sdk/client.js';
import { splitHeader } from './editor.js';

const base = '/plugin';
const layout = 'body{margin:auto;padding:2em;max-width:880px;background:white;color:#20242b}' +
  'img,svg{max-width:100%;height:auto}pre,code{white-space:pre-wrap;overflow-wrap:anywhere}' +
  'pre,tr,blockquote,svg,img{break-inside:avoid}h1,h2,h3{break-after:avoid}' +
  '@media print{body{padding:0;max-width:none}pre code{white-space:pre-wrap!important}}';

function styles() {
  return ['vendor/index.css', 'vendor/css/content-theme/light.css', 'vendor/js/highlight.js/styles/github.min.css',
    'vendor/js/katex/katex.min.css'].map(path => host.text(path)).join('\n') + layout;
}

async function settle(page, content) {
  // Vditor.preview resolves before async code blocks have finished drawing.
  const until = performance.now() + 8000;
  while (performance.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 90));
    const drawing = [...content.querySelectorAll('.language-mermaid')].some(node =>
      !node.querySelector('svg') && !node.classList.contains('vditor-reset--error'));
    const pending = [...page.querySelectorAll('link[rel="stylesheet"]')].some(node => !node.sheet);
    const math = [...content.querySelectorAll('.language-math')].some(node => !node.querySelector('.katex,.katex-error'));
    if (!drawing && !pending && !math && (!content.querySelector('pre code') || page.defaultView.hljs)) break;
  }
  await page.fonts.ready;
}

export async function exportView(doc, action) {
  const page = document;
  const content = page.createElement('div');
  content.style.cssText = 'position:fixed;left:-2000px;top:0;width:960px';
  page.body.append(content);
  try {
    await window.Vditor.preview(content, splitHeader(doc.text).body, {
      cdn: base, lang: 'zh_CN', markdown: { sanitize: true },
      theme: { current: 'light', path: base + '/dist/css/content-theme' },
      render: { media: { enable: false } }, hljs: { style: 'github' },
    });
    await settle(page, content);
    content.querySelectorAll('.vditor-copy,script,style,object,iframe').forEach(el => el.remove());
    for (const image of content.querySelectorAll('img')) {
      const src = image.getAttribute('src') || '';
      const data = await localImage(doc, src).catch(() => null);
      if (data) image.src = data;
      else if (!/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(src)) image.replaceWith(image.alt || src);
    }
    const clean = DOMPurify.sanitize(content.innerHTML, {
      FORBID_TAGS: ['style', 'form', 'audio', 'video', 'object', 'iframe'], FORBID_ATTR: ['srcset'],
    });
    const name = doc.name.replace(/\.(md|markdown)$/i, '');
    const article = '<article class="vditor-reset">' + clean + '</article>';
    if (action === 'rich') return article;
    if (action === 'print') return output.print(name, article, styles());
    const title = page.createElement('title');
    title.textContent = name;
    const html = '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; ' +
      'font-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
      title.outerHTML + '<style>' + styles() + '</style></head><body>' + article + '</body></html>';
    await download(name + '.html', html);
  } finally { content.remove(); }
}
