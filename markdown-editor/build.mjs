import { build, transform } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const fonts = [
  'AMS-Regular', 'Caligraphic-Bold', 'Caligraphic-Regular', 'Fraktur-Bold', 'Fraktur-Regular',
  'Main-Bold', 'Main-BoldItalic', 'Main-Italic', 'Main-Regular', 'Math-BoldItalic', 'Math-Italic',
  'SansSerif-Bold', 'SansSerif-Italic', 'SansSerif-Regular', 'Script-Regular', 'Size1-Regular',
  'Size2-Regular', 'Size3-Regular', 'Size4-Regular', 'Typewriter-Regular',
];
const vendorFiles = [
  'index.css', 'index.min.js', 'css/content-theme/light.css', 'css/content-theme/dark.css',
  'js/i18n/zh_CN.js', 'js/icons/ant.js', 'js/lute/lute.min.js', 'js/mermaid/mermaid.min.js',
  'js/highlight.js/highlight.min.js', 'js/highlight.js/third-languages.js',
  'js/highlight.js/styles/github.min.css', 'js/highlight.js/styles/github-dark.min.css',
  'js/katex/katex.min.css', 'js/katex/katex.min.js', 'js/katex/mhchem.min.js',

];


const root = fileURLToPath(new URL('./', import.meta.url));
const output = join(root, 'dist');
const vendor = join(root, 'node_modules/vditor/dist');
await build({
  absWorkingDir: root, entryPoints: ['src/view.jsx'], outfile: join(output, 'editor.js'),
  bundle: true, format: 'iife', minify: true, jsx: 'automatic', target: 'chrome111',
  charset: 'utf8', loader: { '.css': 'text' }, legalComments: 'inline',
});

// The stock copy button uses inline JS. Bind its events in the frame adapter instead.
// Leave unsupported diagram fences as source, including the network-backed PlantUML renderer.
const original = await readFile(join(vendor, 'index.js'), 'utf8');
// Resolve Vditor's lazy script/style requests only from the signed resource table.
const resolveAsset = String.raw`path.replace(/^.*?\/dist\//, 'vendor/').split('?')[0]`;
const offline = original
  .replace(/var addScriptSync = function \(path, id\) \{[\s\S]*?\n\};/,
    'var addScriptSync = function(path, id) { MeridianWeb.script(' + resolveAsset + ', id); };')
  .replace(/var addScript = function \(path, id\) \{[\s\S]*?\n\};/,
    'var addScript = async function(path, id) { MeridianWeb.script(' + resolveAsset + ', id); };')
  .replace(/var addStyle = function \(url, id\) \{[\s\S]*?\n\};/,
    'var addStyle = function(path, id) { MeridianWeb.style(' + resolveAsset + ', id, path); };')
  .replace('iconScript.remove();', '/* Shared by all document tabs. */')
  .replace('securityLevel: "loose"', 'securityLevel: "strict"')
  .replace('htmlLabels: true', 'htmlLabels: false')
  .replace(/^ +divElement\.innerHTML = "<span aria-label=.*iconHTML, "<\/span>"\);$/m,
    '        divElement.innerHTML = \'<span role="button" aria-label="复制代码" title="复制代码">\' + iconHTML + "</span>";')
  .replace(/^ +\(0,(?:abc|SMILES|markmap|flowchart|graphviz|wavedrom|chart|mindmap|plantuml)Render\/\* .*$/gm, '');
if (!offline.includes('MeridianWeb.style') || !offline.includes('title="复制代码"') || offline.includes('(0,plantumlRender')) {
  throw Error('Review Vditor offline adapters before upgrading.');
}
const { code } = await transform(offline, { minify: true, charset: 'utf8', legalComments: 'inline' });
for (const name of vendorFiles) {
  const dest = join(output, 'vendor', name);
  await mkdir(dirname(dest), { recursive: true });
  if (name === 'index.min.js') await writeFile(dest, code);
  else if (name === 'js/katex/katex.min.css') {
    let sheet = await readFile(join(vendor, name), 'utf8');
    for (const font of fonts) {
      const file = 'KaTeX_' + font + '.woff2';
      const bytes = await readFile(join(vendor, 'js/katex/fonts', file));
      sheet = sheet.replace('fonts/' + file, 'data:font/woff2;base64,' + bytes.toString('base64'));
    }
    await writeFile(dest, sheet.replace(/,url\(fonts\/[^}]+/g, ''));
  }
  else await copyFile(join(vendor, name), dest);
}
await copyFile(join(root, 'src/style.css'), join(output, 'editor.css'));
await copyFile(join(root, 'icon.svg'), join(output, 'icon.svg'));
const licenses = [
  'vditor/LICENSE', 'vditor/dist/js/highlight.js/LICENSE', 'diff-match-patch/LICENSE',
  'dompurify/LICENSE', 'lucide-react/LICENSE', 'react/LICENSE', 'react-dom/LICENSE', 'scheduler/LICENSE',
];
const notices = await Promise.all(licenses.map(async path =>
  path + '\n' + (await readFile(join(root, 'node_modules', path), 'utf8')).trimEnd()));
notices.unshift((await readFile(join(root, '../LICENSE'), 'utf8')).trimEnd());
notices.push((await readFile(join(root, 'THIRD-PARTY.txt'), 'utf8')).trimEnd());
await writeFile(join(output, 'LICENSES.txt'), 'Vditor 4.0.1 adapted for offline rendering and CSP.\n\n' + notices.join('\n\n') + '\n');
