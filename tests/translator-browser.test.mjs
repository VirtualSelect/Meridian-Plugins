import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';

const chrome = process.env.MERIDIAN_TEST_CHROME;
const playwright = process.env.MERIDIAN_TEST_PLAYWRIGHT;
const assets = {
  'pdf.worker.js': 'pdfjs-dist/build/pdf.worker.min.mjs',
  'ocr-worker.js': 'tesseract.js/dist/worker.min.js',
  'ocr-core.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
  ...Object.fromEntries(['chi_sim', 'eng'].map(lang => [lang + '.traineddata.gz',
    '@tesseract.js-data/' + lang + '/4.0.0_best_int/' + lang + '.traineddata.gz'])),
};

test('isolated browser translator', { skip: !chrome || !playwright, timeout: 90000 }, async t => {
  const { chromium } = await import(playwright);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: [
    '--disable-background-networking', '--disable-sync', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND',
  ] });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const unexpected = [], resources = [];
  const origin = 'http://127.0.0.1:44339';
  const result = await build({ stdin: { contents: [
    'export * from "./document-translator/index.mjs";',
    'export {officePackage} from "./document-converter/index.mjs";',
    'export {zipSync,unzipSync,strFromU8,strToU8} from "fflate";',
    'export {PDFDocument} from "pdf-lib";',
  ].join('\n'), resolveDir: process.cwd() }, write: false, platform: 'browser', format: 'iife',
    target: 'es2022', bundle: true, minify: true, globalName: 'tool' });
  await context.route('**/*', async route => {
    const request = route.request(), u = new URL(request.url());
    if (u.origin === origin && request.method() === 'GET') {
      if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Test</title>' });
      const asset = u.pathname.match(/^\/(?:platform\/office|mobile\/translation)\/([^/]+)$/)?.[1];
      if (asset && Object.hasOwn(assets, asset)) {
        resources.push(u.pathname);
        return route.fulfill({ contentType: asset.endsWith('js') ? 'text/javascript' : 'application/octet-stream',
          body: await readFile('node_modules/' + assets[asset]) });
      }
    }
    unexpected.push(u.pathname);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => unexpected.push(error.message));
  await page.goto(origin);
  await page.addScriptTag({ content: result.outputFiles[0].text });
  await t.test('HTML stays inert on import and export, no scripts or external resources', async () => {
    const result = await page.evaluate(async () => {
      const { analyze, exportDocument } = tool;
      const source = '<h1>News</h1><p>Day <a href="/evil">one</a></p><img src="/image" onerror="window.bad=1">' +
        '<iframe src="/frame"></iframe><script>window.bad=1</script><style>@import "/evil.css";</style>' +
        '<div hidden>Hidden</div><object data="/not-allowed"></object><code>secret</code>';
      const file = new File([source], 'news.html');
      const doc = await analyze(file);
      const translated = await exportDocument(doc, new Map([[doc.segments[1].id, '<script>attack()</script>']]));
      return { lines: doc.segments.map(s => s.text), section: doc.segments[1].section, changed: !!window.bad, html: await translated.text() };
    });
    assert.deepEqual(result.lines, ['News', 'Day one']);
    assert.equal(result.section, 'News');
    assert.equal(result.changed, false);
    assert.match(result.html, /<h1>News<\/h1>.*&lt;script&gt;/s);
    assert.doesNotMatch(result.html, /<script|img|iframe|style|href/i);
  });
  await t.test('PPTX uses presentation order and retains non-text content', async () => {
    const state = await page.evaluate(async () => {
      const { analyze, exportDocument, zipSync, strToU8 } = tool;
      const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
      const slide = text => strToU8('<a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>' +
        text + '</a:t></a:r></a:p>');
      const file = new File([zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'ppt/presentation.xml': strToU8('<presentation xmlns:r="' + rel + '"><sldId id="3" r:id="rId3"/><sldId id="2" r:id="rId2"/></presentation>'),
        'ppt/_rels/presentation.xml.rels': strToU8('<Relationships><Relationship Id="rId2" Target="slides/slide2.xml"/>' +
          '<Relationship Id="rId3" Target="slides/slide3.xml"/></Relationships>'),
        'ppt/slides/slide2.xml': slide('Second'), 'ppt/slides/slide3.xml': slide('First'),
      })], 'sample.pptx');
      const doc = await analyze(file);
      const result = await exportDocument(doc, new Map([[doc.segments[0].id, '首张']]));
      return (await analyze(result)).segments.map(s => [s.page, s.text]);
    });
    assert.deepEqual(state, [[1,'首张'], [2,'Second']]);
  });
  await t.test('Word headings, table text, markup and original bytes', async () => {
    const state = await page.evaluate(async () => {
      const { officePackage, analyze, exportDocument, unzipSync, strFromU8 } = tool;
      const file = new File([officePackage('# Summary\nText\n| Value | Count |\n| --- | --- |\n| Apple | 42 |')], 'fixture.docx');
      const before = new Uint8Array(await file.arrayBuffer());
      const doc = await analyze(file);
      const item = doc.segments.find(s => s.text === 'Apple');
      const translated = await exportDocument(doc, new Map([[item.id, '果实 <&>']]));
      const xml = strFromU8(unzipSync(new Uint8Array(await translated.arrayBuffer()))['word/document.xml']);
      const after = new Uint8Array(await file.arrayBuffer());
      return { same: before.every((n, i) => after[i] === n), xml, item,
        back: (await analyze(translated)).segments.find(s => s.id === item.id).text };
    });
    assert.equal(state.same, true);
    assert.equal(state.item.section, 'Summary');
    assert.match(state.item.location, /表格/);
    assert.match(state.xml, /<w:tbl>.*果实 &lt;&amp;&gt;.*42.*<\/w:tbl>/);
    assert.equal(state.back, '果实 <&>');
  });
  await t.test('HTML and Word distinguish adjacent same-name headings across tags and styled runs', async () => {
    const states = await page.evaluate(async () => {
      const { analyze, selectSegments, exportDocument, officePackage, unzipSync, zipSync, strFromU8, strToU8 } = tool;
      const parts = unzipSync(new Uint8Array(await officePackage('# Summary\n# Summary\nAlpha\n# Summary\nBravo').arrayBuffer()));
      const path = 'word/document.xml';
      parts[path] = strToU8(strFromU8(parts[path]).replaceAll('>Summary</w:t></w:r>',
        '>Sum</w:t></w:r><w:r><w:t>mary</w:t></w:r>'));
      const heading = '<h2><span>Sum</span><em>mary</em></h2>';
      const files = [
        new File([heading + heading + '<p>Alpha</p>' + heading + '<p>Bravo</p>'], 'report.html'),
        new File([zipSync(parts)], 'report.docx'),
      ];
      return Promise.all(files.map(async file => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const doc = await analyze(file);
        const keys = [...new Set(doc.segments.map(s => s.sectionKey))];
        const groups = keys.map(section => selectSegments(doc, { section }));
        let ambiguous = false;
        try { selectSegments(doc, { section:'Summary' }); } catch (e) { ambiguous = /重名/.test(e.message); }
        const chosen = groups[1].at(-1);
        const copy = await exportDocument(doc, new Map([[chosen.id, '甲']]));
        const after = await analyze(copy);
        const original = new Uint8Array(await file.arrayBuffer());
        return {
          ambiguous, groups:groups.map(group => group.map(row => row.text)),
          labels:groups.map(group => group[0].sectionLabel),
          stable:doc.segments.every((s,i) => s.section === 'Summary' && s.id === after.segments[i].id &&
            s.sectionKey === after.segments[i].sectionKey),
          restored:selectSegments(after, { section:keys[1] }).at(-1).text,
          untouched:selectSegments(after, { section:keys[2] }).at(-1).text,
          original:original.length === bytes.length && original.every((b,i) => bytes[i] === b),
        };
      }));
    });
    for (const [i, state] of states.entries()) {
      const heading = i ? ['Sum','mary'] : ['Summary'];
      assert.deepEqual(state.groups, [heading, [...heading,'Alpha'], [...heading,'Bravo']]);
      assert.deepEqual(state.labels, (i ? [1,3,6] : [1,2,4]).map(n => 'Summary · 第 ' + n + ' 段'));
      assert.ok(state.ambiguous && state.stable && state.original);
      assert.equal(state.restored,'甲');
      assert.equal(state.untouched,'Bravo');
    }
  });
  await t.test('XLSX shared strings, formula, style, reference and independent worksheets', async () => {
    const state = await page.evaluate(async () => {
      const { officePackage, analyze, exportDocument, unzipSync, zipSync, strFromU8, strToU8 } = tool;
      const files = unzipSync(new Uint8Array(await officePackage([['a']], true).arrayBuffer()));
      const path = 'xl/worksheets/sheet1.xml';
      const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
      files[path] = strToU8('<worksheet xmlns="' + ns + '"><cols><col min="7" max="7" hidden="1"/></cols><sheetData><row r="2">' +
        '<c r="A2" t="s" s="2"><v>0</v></c><c r="C2" t="s"><v>0</v></c>' +
        '<c r="D2"><f>SUM(E2:F2)</f><v>42</v></c><c r="E2"><v>12</v></c><c r="F2"><v>30</v></c>' +
        '<c r="G2" t="s"><v>0</v></c></row><row r="3" hidden="1"><c r="A3" t="s"><v>0</v></c></row>' +
        '</sheetData><mergeCells count="1"><mergeCell ref="A2:B2"/></mergeCells></worksheet>');
      files['xl/sharedStrings.xml'] = strToU8('<sst xmlns="' + ns + '"><si><t>Shared</t></si></sst>');
      const file = new File([zipSync(files)], 'sample.xlsx');
      const doc = await analyze(file);
      const map = new Map([[doc.segments[0].id, '=SUM(A1)']]);
      const target = await exportDocument(doc, map);
      const separate = await exportDocument(doc, map, { layout: 'sheets' });
      const parts = unzipSync(new Uint8Array(await separate.arrayBuffer()));
      const changed = strFromU8(unzipSync(new Uint8Array(await target.arrayBuffer()))[path]);
      const rows = (await analyze(separate)).segments.map(s => [s.sheet, s.cell, s.text]);
      const same = strFromU8(parts[path]) === strFromU8(files[path]);
      files[path] = strToU8(strFromU8(files[path]).replace('SUM(E2:F2)', 'WEBSERVICE(A1)'));
      let blocked;
      try { await analyze(new File([zipSync(files)], 'blocked.xlsx')); } catch (e) { blocked = e.message; }
      return { rows, changed, same, blocked };
    });
    assert.equal(state.same, true);
    assert.deepEqual(state.rows, [['Sheet1','A2','Shared'], ['Sheet1','C2','Shared'],
      ['Sheet1·译文','A2','=SUM(A1)'], ['Sheet1·译文','C2','Shared']]);
    assert.match(state.changed, /t="inlineStr" s="2".*<f>SUM\(E2:F2\)<\/f>.*ref="A2:B2"/);
    assert.match(state.blocked, /活动公式/);
  });
  await t.test('DOCX preserves inline styles, internal links, numbering and revision boundaries in a table', async () => {
    const state = await page.evaluate(async () => {
      const { officePackage, analyze, exportDocument, unzipSync, zipSync, strFromU8, strToU8 } = tool;
      const path = 'word/document.xml';
      const parts = unzipSync(new Uint8Array(await officePackage('fixture').arrayBuffer()));
      const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      const run = (text, style = '') => '<w:r>' + (style ? '<w:rPr>' + style + '</w:rPr>' : '') +
        '<w:t xml:space="preserve">' + text + '</w:t></w:r>';
      const paragraph = body => '<w:p>' + body + '</w:p>';
      const table = '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>' +
        paragraph('<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
          run('Read ') + '<w:hyperlink w:anchor="ref">' + run('Chap', '<w:b/>') + run('ter', '<w:b/>') +
          '</w:hyperlink>' + run(' today', '<w:i/>')) + '</w:tc></w:tr></w:tbl>';
      const body = table + paragraph('<w:bookmarkStart w:id="1" w:name="ref"/>' + run('References') + '<w:bookmarkEnd w:id="1"/>') +
        paragraph('<w:ins w:id="2" w:author="Fixture">' + run('Inserted') + '</w:ins>') +
        paragraph('<w:moveFrom w:id="3" w:author="Fixture">' + run('Moved') + '</w:moveFrom>') +
        paragraph(run('Hidden', '<w:vanish/>')) + paragraph('<w:fldSimple w:instr="PAGE">' + run('Page') + '</w:fldSimple>') +
        paragraph(run('Inherited', '<w:rStyle w:val="SecretChild"/>'));
      parts[path] = strToU8(strFromU8(parts[path]).replace(/<w:body>.*<\/w:body>/s, '<w:body>' + body + '</w:body>'));
      parts['word/numbering.xml'] = strToU8('<w:numbering xmlns:w="' + ns + '"><w:abstractNum w:abstractNumId="0">' +
        '<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>' +
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>');
      parts['word/_rels/document.xml.rels'] = strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
      parts['word/styles.xml'] = strToU8('<w:styles xmlns:w="' + ns + '">' +
        '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>' +
        '<w:style w:type="character" w:styleId="SecretChild">' +
        '<w:basedOn w:val="Secret"/></w:style><w:style w:type="character" w:styleId="Secret">' +
        '<w:rPr><w:vanish/></w:rPr></w:style></w:styles>');
      parts['[Content_Types].xml'] = strToU8(strFromU8(parts['[Content_Types].xml']).replace('</Types>',
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
      const source = new File([zipSync(parts)], 'formatted.docx');
      const doc = await analyze(source);
      const map = new Map(doc.segments.slice(0, 3).map((s, i) => [s.id, ['请读','章节','今天'][i]]));
      const target = await exportDocument(doc, map);
      const exported = unzipSync(new Uint8Array(await target.arrayBuffer()));
      const xml = new DOMParser().parseFromString(strFromU8(exported[path]), 'application/xml');
      const first = name => xml.getElementsByTagNameNS(ns, name)[0];
      const back = await analyze(target);
      parts['word/_rels/document.xml.rels'] = strToU8(strFromU8(parts['word/_rels/document.xml.rels']).replace(
        '</Relationships>', '<Relationship Id="rId3" TargetMode="External" Target="https://example.invalid/" Type="hyperlink"/></Relationships>'));
      let blocked = false;
      try { await analyze(new File([zipSync(parts)], 'external.docx')); } catch { blocked = true; }
      return { before: doc.segments.map(s => s.text.trim()), after: back.segments.map(s => s.text.trim()),
        ids: doc.segments.map(s => s.id), roundTrip: back.segments.map(s => s.id), warnings: target.warnings,
        link: first('hyperlink').getAttributeNS(ns, 'anchor'), bold: first('b').parentNode.parentNode.textContent,
        italic: first('i').parentNode.parentNode.textContent, table: first('tc').textContent,
        num: first('numId').getAttributeNS(ns, 'val'), moved: first('moveFrom').textContent, inserted: first('ins').textContent,
        numbering: strFromU8(parts['word/numbering.xml']) === strFromU8(exported['word/numbering.xml']), blocked };
    });
    assert.deepEqual(state.before, ['Read', 'Chapter', 'today', 'References']);
    assert.deepEqual(state.after, ['请读', '章节', '今天', 'References']);
    assert.deepEqual(state.ids, state.roundTrip);
    assert.equal(state.table, '请读 章节 今天');
    assert.equal(state.link, 'ref');
    assert.equal(state.bold, '章节');
    assert.equal(state.italic.trim(), '今天');
    assert.equal(state.num, '1');
    assert.equal(state.numbering, true);
    assert.equal(state.moved, 'Moved');
    assert.equal(state.inserted, 'Inserted');
    assert.equal(state.blocked, true);
    assert.match(state.warnings.join(' '), /修订/);
    assert.match(state.warnings.join(' '), /分段/);
  });
  await t.test('XLSX range-only export preserves merged cells, references, formatting and hidden source data', async () => {
    const state = await page.evaluate(async () => {
      const { officePackage, analyze, selectSegments, exportDocument, unzipSync, zipSync, strFromU8, strToU8 } = tool;
      const parts = unzipSync(new Uint8Array(await officePackage([['fixture']], true).arrayBuffer()));
      const path = 'xl/worksheets/sheet1.xml', aux = 'xl/worksheets/sheet2.xml', styles = 'xl/styles.xml';
      const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
      const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
      const append = (path, end, xml) => { parts[path] = strToU8(strFromU8(parts[path]).replace(end, xml + end)); };
      append('xl/workbook.xml', '</sheets>', '<sheet name="Other Data" sheetId="2" state="veryHidden" r:id="rId2"/>');
      append('xl/_rels/workbook.xml.rels', '</Relationships>',
        '<Relationship Id="rId2" Type="' + rel + 'worksheet" Target="worksheets/sheet2.xml"/>' +
        '<Relationship Id="rId3" Type="' + rel + 'styles" Target="styles.xml"/>');
      append('[Content_Types].xml', '</Types>',
        '<Override PartName="/' + aux + '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/' + styles + '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>');
      parts[styles] = strToU8('<styleSheet xmlns="' + ns + '"><fonts count="2"><font/><font><b/></font></fonts>' +
        '<fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders>' +
        '<cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>');
      const cell = (addr, text) => '<c r="' + addr + '" s="1" t="inlineStr"><is><t>' + text + '</t></is></c>';
      const formula = "'Other Data'!A1+E1";
      const wrapper = body => strToU8('<worksheet xmlns="' + ns + '">' + body + '</worksheet>');
      parts[aux] = wrapper('<sheetData><row r="1"><c r="A1"><v>13</v></c>' + cell('B1', 'Internal') + '</row></sheetData>');
      parts[path] = wrapper('<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/>' +
        '<cols><col min="3" max="3" width="0"/></cols><sheetData><row r="1" hidden="0">' +
        cell('A1', 'Budget') + cell('B1', 'Covered') + cell('C1', 'Collapsed') +
        '<c r="D1"><f>' + formula + '</f><v>42</v></c><c r="E1"><v>29</v></c>' + cell('F1', 'Unselected') +
        '<c r="G1" t="str"><f t="array" ref="G1:G2">F1:F2</f><v>Unselected</v></c>' +
        '</row><row r="2" hidden="0">' + cell('A2', 'Covered below') +
        '<c r="G2" t="str"><v>Cached result</v><extLst><ext uri="fixture"/></extLst></c>' +
        '</row><row r="3">' + cell('A3', 'Invisible') + '</row><row r="4" ht="0">' + cell('A4', 'Zero height') +
        '</row></sheetData><mergeCells count="1"><mergeCell ref="A1:B2"/></mergeCells>' +
        '<hyperlinks><hyperlink ref="F1" location="Sheet1!A1"/></hyperlinks>');
      const bytes = zipSync(parts), file = new File([bytes], 'budget.xlsx');
      const doc = await analyze(file);
      const chosen = selectSegments(doc, { sheet:'Sheet1', range:'A1:B2' });
      const translated = new Map(chosen.map(s => [s.id, '预算']));
      const outputs = [];
      for (const layout of ['target','sheets']) {
        const result = await exportDocument(doc, translated, { layout });
        const out = unzipSync(new Uint8Array(await result.arrayBuffer()));
        const xml = strFromU8(out[layout === 'target' ? path : 'xl/worksheets/translated3.xml']);
        const same = name => strFromU8(out[name]) === strFromU8(parts[name]);
        outputs.push({ xml, sameSheet: same(path), sameHidden: same(aux), sameStyles: same(styles),
          rows: (await analyze(result)).segments.map(s => [s.sheet, s.cell, s.text]), warnings: result.warnings });
      }
      const after = new Uint8Array(await file.arrayBuffer());
      return { outputs, visible: doc.segments.map(s => s.cell), chosen: chosen.map(s => s.cell),
        same: bytes.length === after.length && bytes.every((v,i) => after[i] === v) };
    });
    assert.deepEqual(state.visible, ['A1','F1']);
    assert.deepEqual(state.chosen, ['A1']);
    assert.equal(state.same, true);
    const [target, separate] = state.outputs;
    assert.deepEqual(target.rows, [['Sheet1','A1','预算'], ['Sheet1','F1','Unselected']]);
    assert.deepEqual(separate.rows, [['Sheet1','A1','Budget'], ['Sheet1','F1','Unselected'],
      ['Sheet1·译文','A1','预算'], ['Sheet1·译文','F1','Unselected']]);
    assert.equal(separate.sameSheet, true);
    assert.match(target.xml, /<hyperlink /);
    assert.match(target.xml, /<extLst>/);
    assert.doesNotMatch(separate.xml, /<hyperlink |<extLst>/);
    for (const output of state.outputs) {
      assert.ok(output.sameHidden && output.sameStyles);
      assert.match(output.xml, /r="A1" s="1" t="inlineStr".*预算/);
      assert.match(output.xml, /<f>'Other Data'!A1\+E1<\/f><v>42<\/v>/);
      assert.match(output.xml, /mergeCell ref="A1:B2"/);
      assert.match(output.xml, /ref="G1:G2".*Cached result/);
      assert.match(output.xml, /Covered below.*Invisible/);
      assert.match(output.warnings.join(' '), /合并/);
    }
  });
  await t.test('mixed PDF and photo OCR, consent, positions, output formats and mobile assets', async () => {
    const state = await page.evaluate(async () => {
      const { PDFDocument, analyze, exportDocument } = tool;
      const c = document.createElement('canvas');
      c.width = 900; c.height = 220;
      const ctx = c.getContext('2d');
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 900, 220);
      ctx.font = 'bold 66px sans-serif'; ctx.fillStyle = 'black';
      ctx.fillText('ANNUAL REPORT', 70, 135);
      const png = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
      const pdf = await PDFDocument.create();
      const pic = await pdf.embedPng(await png.arrayBuffer());
      pdf.addPage([450, 260]).drawText('Native line', { x: 12, y: 218 });
      const scanned = pdf.addPage([450, 260]);
      scanned.drawImage(pic, { x: 0, y: 10, width: 450, height: 110 });
      const mixed = pdf.addPage([450, 260]);
      mixed.drawText('Caption', { x: 12, y: 218 });
      mixed.drawImage(pic, { x: 0, y: 10, width: 450, height: 110 });
      const file = new File([await pdf.save()], 'mixed.pdf');
      const plain = await analyze(file);
      const opts = { ocr: true, assetRoot: '/mobile/translation/' };
      const full = await analyze(file, opts);
      const image = await analyze(new File([png], 'report.png'), opts);
      const jpg = await new Promise(resolve => c.toBlob(resolve, 'image/jpeg'));
      const photo = await analyze(new File([jpg], 'source.jpeg'), opts);
      const jpeg = await exportDocument(photo, new Map());
      const imageCopy = await exportDocument(full,new Map(),{format:'jpg',layout:'parallel'});
      const bytes = new Uint8Array(await imageCopy.arrayBuffer());
      const many = await analyze(new File([('Report\n').repeat(55)], 'multi.txt'));
      const multi = await exportDocument(many, new Map(), { format: 'png' });
      const images = Object.keys(tool.unzipSync(new Uint8Array(await multi.arrayBuffer())));
      const values = new Map([[full.segments[0].id, '原生']]);
      const pair = await exportDocument(full, values, { layout: 'parallel', format: 'pdf' });
      const rendered = await exportDocument(image, new Map(), { format: 'png' });
      return { plain: plain.segments.map(s => s.text), warnings: plain.warnings,
        lines: full.segments, recognized: image.segments[0], type: rendered.type, jpeg: jpeg.type, jpg:[imageCopy.type,...bytes.slice(0,3),...bytes.slice(-2)], images,
        pages: (await PDFDocument.load(await pair.arrayBuffer())).getPageCount() };
    });
    assert.deepEqual(state.plain, ['Native line', 'Caption']);
    assert.match(state.warnings.join(' '), /未允许/);
    assert.equal(state.pages, 1);
    assert.equal(state.type, 'image/png');
    assert.equal(state.jpeg, 'image/jpeg');
    assert.deepEqual(state.jpg,['image/jpeg',255,216,255,255,217]);
    assert.deepEqual(state.images, ['page-001.png','page-002.png','page-003.png']);
    assert.match(state.recognized.text, /REPORT/i);
    assert.ok(state.recognized.confidence > 0 && state.recognized.box.width > 0);
    for (const n of [2, 3]) assert.ok(state.lines.some(s => s.page === n && /REPORT/i.test(s.text)));
    assert.ok(resources.includes('/platform/office/pdf.worker.js'));
    assert.ok(resources.includes('/mobile/translation/pdf.worker.js'));
    assert.ok(resources.includes('/mobile/translation/ocr-worker.js'));
    assert.ok(!resources.includes('/platform/office/ocr-worker.js'));
  });
  assert.deepEqual(unexpected, []);
});
