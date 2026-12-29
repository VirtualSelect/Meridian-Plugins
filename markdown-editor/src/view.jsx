import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, ChevronDown, ChevronRight, Clipboard, Copy, Download, Expand, FileCode2,
  FilePlus2, FileText, Folder, FolderOpen, ListTree, Minimize2, PanelLeft,
  PanelRight, Plus, Printer, RefreshCw, Save, SaveAll, Search, Trash2, X } from 'lucide-react';
import { Documents } from './documents.js';
import { mountEditor, headings, selectSource } from './editor.js';
import { markdownName } from './file-system.js';
import { temporary, recentFiles } from './drafts.js';
import { host, directory as folders, lifecycle, storage } from '../../web-sdk/client.js';

const modes = { ir: '即时渲染', wysiwyg: '所见即所得', sv: '源码分屏', raw: '原始源码' };
function Tool({ icon: Icon, label, action, text, active, disabled }) {
  return <button type="button" title={label} aria-label={label} onClick={action} disabled={disabled}
    className={active ? 'active' : ''}><Icon size={16}/>{text}</button>;
}

function Editor({ app, doc }) {
  const ref = useRef();
  const raw = doc.mode === 'raw';
  useLayoutEffect(() => {
    const input = ref.current;
    if (raw) {
      doc.editor = {
        flush() { app.change(doc, input.value); },
        insert(text) {
          input.focus();
          document.execCommand('insertText', false, text);
          app.change(doc, input.value);
        },
        scroll(index, pos) { selectSource(input, pos); },
      };
      if (doc === app.active && !app.find && navigator.userActivation.isActive) input.focus();
    } else {
      try { doc.editor = mountEditor(input, doc, app); }
      catch (error) {
        app.notify('渲染资源加载失败，已切换到原始源码。' + error.message, true);
        doc.mode = 'raw';
        app.render();
      }
    }
    return () => {
      doc.editor?.destroy?.();
      doc.editor = null;
    };
  }, []);
  if (raw) return <textarea className="source" ref={ref} aria-label="Markdown 原始源码"
    defaultValue={doc.text} spellCheck={false} onInput={e => app.change(doc, e.currentTarget.value)}/>;
  return <div ref={ref} id={'tab-' + doc.id} className="editor" aria-label={'编辑 ' + doc.name} />;
}

function Find({ app }) {
  const search = useRef();
  useLayoutEffect(() => { search.current.focus(); }, [app.find]);
  const [term, setTerm] = useState('');
  const [replacement, setReplacement] = useState('');
  const matches = term ? app.active.text.split(term).length - 1 : 0;
  function next(replace) {
    const input = app.host.querySelector('.page:not([hidden]) textarea');
    if (!matches || !input) return;
    if (replace === 'all') {
      input.focus();
      input.select();
      const replaced = input.value.replaceAll(term, () => replacement);
      if (!document.execCommand('insertText', false, replaced)) input.setRangeText(replaced, 0, input.value.length);
      app.change(app.active, input.value);
      return;
    }
    if (replace === 'one' && input.value.slice(input.selectionStart, input.selectionEnd) === term) {
      input.focus();
      if (!document.execCommand('insertText', false, replacement)) input.setRangeText(replacement);
      app.change(app.active, input.value);
    }
    let pos = input.value.indexOf(term, input.selectionEnd);
    if (pos < 0) pos = input.value.indexOf(term);
    if (pos >= 0) selectSource(input, pos, pos + term.length);
  }
  return <div className="find">
    <input ref={search} aria-label="查找内容" placeholder="查找" value={term} onChange={e => setTerm(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) next(); }}/>
    <small>{matches} 处</small>
    <button onClick={() => next()}>下一个</button>
    {app.find.replace ? <>
      <input aria-label="替换内容" placeholder="替换为" value={replacement} onChange={e => setReplacement(e.target.value)}/>
      <button onClick={() => next('one')}>替换</button>
      <button onClick={() => next('all')}>全部替换</button>
    </> : <button onClick={() => app.search(true)}>替换</button>}
    <Tool icon={X} label="关闭查找" action={() => { app.find = null; app.render(); }}/>
  </div>;
}

function FolderTree({ app, directory, depth = 0, query }) {
  const [expanded, setExpanded] = useState(depth === 0);
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const open = expanded || Boolean(query);
  useEffect(() => {
    if (!open) return;
    let current = true;
    async function load() {
      const list = [];
      for (const item of await folders.list(directory)) {
        if (!current) return;
        if (item.kind === 'directory' || markdownName(item.name)) list.push(item);
      }
      list.sort((a,b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
      if (current) setItems(list);
    }
    load().catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [directory, open]);
  const paddingLeft = 10 + 14 * depth;
  return <div className={query && depth ? 'filtered' : ''}>
    <button className="tree folder" style={{paddingLeft}} aria-expanded={open} onClick={() => setExpanded(!expanded)}>
      {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}<Folder size={15}/><span>{directory.name}</span>
    </button>
    {error && <p>{error}</p>}
    {open && items.map(handle => handle.kind === 'directory'
      ? <FolderTree key={handle.name} app={app} directory={handle} depth={depth+1} query={query}/>
      : handle.name.toLowerCase().includes(query) && <button key={handle.name} className="tree file"
        style={{paddingLeft: paddingLeft + 21}} title={handle.name}
        onClick={() => app.run(() => app.openFile({ handle, directory, root: app.folder }))}>
        <FileText size={15}/><span>{handle.name}</span></button>)}
  </div>;
}

function Files({ app }) {
  const [tab, setTab] = useState('files');
  const [filter, setFilter] = useState('');
  const [revision, refresh] = useState(0);
  const query = filter.trim().toLowerCase();
  return <aside className="files">
    <div className="sidehead">
      <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>文件</button>
      <button className={tab === 'recent' ? 'active' : ''} onClick={() => setTab('recent')}>最近</button>
      <i/>
      {tab === 'files' && app.folder && <Tool icon={RefreshCw} label="刷新文件树" action={() => refresh(revision + 1)}/>}
      {tab === 'recent' && !!app.recent.length && <Tool icon={Trash2} label="清除最近记录" action={() =>
        app.run(async () => { app.recent = await recentFiles(null); app.render(); })}/>}
    </div>
    <label className="filter"><Search size={15}/><input type="search" placeholder="搜索文件名" value={filter}
      onChange={e => setFilter(e.target.value)}/></label>
    <div className="scroll">
      {app.recovery.length > 0 && <section className="recovery">
        <strong>可恢复草稿</strong>
        {app.recovery.map(item => <div className="row" key={item.id}>
          <button className="tree" title={'恢复 · ' + new Date(item.updated).toLocaleString()}
            onClick={() => app.run(() => app.recover(item))}><FileText size={14}/><span>{item.name}</span></button>
          <Tool icon={Trash2} label="删除草稿" action={() => app.run(() => app.recover(item, true))}/>
        </div>)}
      </section>}
      {tab === 'recent' ? app.recent.length ? app.recent.filter(item => item.name.toLowerCase().includes(query))
        .map(item => <button className="tree" key={item.id} onClick={() => app.run(() => app.openFile(item))}>
          <FileText size={15}/><span>{item.name}</span></button>) : <p>暂无最近文件</p>
        : app.folder ? <FolderTree key={revision} directory={app.folder} query={query} app={app}/>
        : <div className="empty"><FolderOpen size={30} strokeWidth={1.4}/>
          {host.getInfo().directory && <button onClick={() => app.run(() => app.openDirectory())}>打开文件夹</button>}
          <button onClick={() => app.run(() => app.open())}>打开 Markdown 文件</button>
        </div>}
    </div>
  </aside>;
}

function Outline({ doc, items }) {
  return <aside className="outline">
    <div className="sidehead"><ListTree size={16}/>文档大纲</div>
    <div className="scroll">{items.length ? items.map((item, index) =>
      <button className="tree" key={item.pos} style={{paddingLeft: 14 + 13 * (item.level - 1)}}
        title={item.title} onClick={() => doc.editor?.scroll(index, item.pos)}><span>{item.title}</span></button>
    ) : <p>暂无标题</p>}</div>
  </aside>;
}

function Splitter({ app, name }) {
  const right = name === 'right';
  function resize(width) {
    app.prefs[name] = Math.min(440, Math.max(160, width));
    app.render();
  }
  return <div className="splitter" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={right ? '调整大纲宽度' : '调整文件栏宽度'}
    onDoubleClick={() => { resize(right ? 200 : 228); app.savePrefs(); }}
    onKeyDown={event => {
      if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      resize(app.prefs[name] + ((event.key === 'ArrowLeft') === right ? 12 : -12));
      app.savePrefs();
    }}
    onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const box = app.host.getBoundingClientRect();
      resize(right ? box.right - e.clientX : e.clientX - box.left);
    }} onPointerUp={() => app.savePrefs()}/>;
}

function Dialog({ state }) {
  const ref = useRef();
  useLayoutEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} onCancel={() => state.answer(null)} aria-label={state.title}>
    <h3>{state.title}</h3>
    {state.message && <p>{state.message}</p>}
    {state.image && <img alt="图片预览" src={state.image}/>}
    {state.diff && <div className="compare">{state.diff.map((value, index) =>
      <section key={index}><strong>{index ? '当前编辑内容' : '磁盘版本'}</strong><pre>{value}</pre></section>)}</div>}
    <footer>
      <button onClick={() => state.answer(null)}>{state.image ? '关闭' : '取消'}</button>
      {state.choices.map(([label, value], i) => <button key={label} className={i ? '' : 'primary'}
        onClick={() => state.answer(value)}>{label}</button>)}
    </footer>
  </dialog>;
}

function Screen({ app }) {
  const doc = app.active;
  const menu = useRef();
  const tabRef = useRef();
  const [narrow, setNarrow] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [exporting, setExporting] = useState(false);
  const items = React.useMemo(() => headings(doc.text), [doc.text]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 860));
    observer.observe(app.host);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!exporting) return;
    const close = e => { if (!e.composedPath().includes(menu.current)) setExporting(false); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('blur', close); };
  }, [exporting]);
  useEffect(() => {
    tabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setDrawer(null);
  }, [doc]);
  function toggle(side) {
    if (narrow) setDrawer(drawer === side ? null : side);
    else {
      app.prefs[side] = !app.prefs[side];
      app.savePrefs();
      app.render();
    }
  }
  const show = side => !app.focus && (narrow ? drawer === side : app.prefs[side]);
  const action = fn => () => app.run(fn);
  const status = doc.saving ? '正在保存…' : doc.draftError ? '草稿保存失败' :
    doc.dirty ? doc.staged === doc.version ? temporary ? '仅本次会话保留草稿' : '本机草稿已保存' : '有未保存修改' :
    doc.saved ? '文件已保存' : doc.untitled ? '新文档' : '已导入';
  return <main style={{ '--left': app.prefs.left + 'px', '--right': app.prefs.right + 'px' }}
    className={app.focus ? 'focus' : ''}>
    <input type="file" hidden multiple ref={el => { app.input = el; }} accept=".md,.markdown" onChange={e => {
      const files = [...e.target.files];
      e.target.value = '';
      app.run(async () => { for (const file of files) await app.openFile({file}); });
    }}/>
    <header>
      {!app.focus && <>
        <Tool icon={PanelLeft} label="文件栏" active={show('files')} action={() => toggle('files')}/>
        <strong>Markdown 编辑器</strong>
        <Tool icon={FilePlus2} label="新建文档" text="新建" action={() => app.newTab()}/>
        <Tool icon={FileText} label="打开文件" text="打开" action={action(() => app.open())}/>
        {!!host.getInfo().directory && <Tool icon={FolderOpen} label="打开文件夹"
          action={action(async () => { await app.openDirectory(); if (!show('files')) toggle('files'); })}/>}
      </>}
      <Tool icon={Save} label="保存" text="保存" disabled={doc.saving} action={action(() => app.save(doc))}/>
      <div ref={menu} className="export">
        <Tool icon={ChevronDown} label="另存及导出" text="导出" action={() => setExporting(!exporting)}/>
        {exporting && <div className="menu">
          {[[SaveAll, '另存为…', 'as'], [Download, '下载 Markdown', 'markdown'], [FileCode2, '导出 HTML', 'html'],
            [Printer, '打印 / 保存为 PDF', 'print'], [Copy, '复制 Markdown', 'source'], [Clipboard, '复制富文本', 'rich']]
            .map(([Icon, label, key]) => <button key={key} onClick={action(() => {
              setExporting(false);
              return key === 'as' ? app.save(doc, true) : app.export(key);
            })}><Icon size={15}/>{label}</button>)}
        </div>}
      </div>
      <i/>
      <Tool icon={Search} label="查找和替换" action={() => app.search(true)}/>
      <select aria-label="编辑模式" value={doc.mode} onChange={event => app.mode(event.target.value)}>
        {Object.entries(modes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <Tool icon={app.focus ? Minimize2 : Expand} label={app.focus ? '退出专注' : '专注模式'}
        action={() => { app.focus = !app.focus; app.render(); }}/>
      {!app.focus && <Tool icon={PanelRight} label="文档大纲" active={show('outline')} action={() => toggle('outline')}/>}
    </header>
    <section className="desk">
      {narrow && drawer && <div className="backdrop" onClick={() => setDrawer(null)}/>}
      {show('files') && <><Files app={app}/><Splitter app={app} name="left"/></>}
      <section className="center">
        {!app.focus && <nav>
          {app.tabs.map(item => <div className={'tab' + (item === doc ? ' selected' : '')}
            ref={item === doc ? tabRef : null} key={item.id}>
            <button title={item.name} onClick={() => app.activate(item)}>
              <FileText size={14}/><span>{item.name}</span>{item.dirty && <b aria-label="未保存"/>}</button>
            <Tool icon={X} label={'关闭 ' + item.name} action={action(() => app.close(item))}/>
          </div>)}
          <Tool icon={Plus} label="新建标签" action={() => app.newTab()}/>
        </nav>}
        {app.find && <Find app={app}/>}
        {app.tabs.map(item => <div key={item.id} className="page" hidden={item !== doc}>
          <Editor key={item.mode + (item.revision || 0)} doc={item} app={app}/>
        </div>)}
      </section>
      {show('outline') && <><Splitter app={app} name="right"/><Outline doc={doc} items={items}/></>}
    </section>
    <footer>
      <span>{doc.text.replace(/\s/g, '').length.toLocaleString('zh-CN')} 字</span>
      <span>UTF-8{doc.bom && ' BOM'}</span><span>{doc.eol === '\r\n' ? 'CRLF' : doc.eol === '\r' ? 'CR' : 'LF'}</span>
      <i/>{doc.saved && !doc.dirty && <Check size={14}/>}<span role="status">{status}</span>
    </footer>
    {app.notice && <button className={'notice' + (app.notice.error ? ' error' : '')} role="alert"
      onClick={() => { app.notice = null; app.render(); }}>{app.notice.message}<X size={14}/></button>}
    {app.dialog && <Dialog state={app.dialog}/>}
  </main>;
}

host.style('vendor/index.css', 'vendor-style');
host.style('editor.css', 'editor-style');
host.script('vendor/index.min.js', 'vditor');
host.script('vendor/js/icons/ant.js', 'vditorIconScript');

const container = document.getElementById('root');
const root = createRoot(container);
const app = new Documents(container);
app.prefs = { left: 228, right: 200, files: true, outline: true };
app.savePrefs = () => app.run(() => storage.layout(app.prefs));
app.render = () => {
  const pending = app.busy || app.dialog || app.tabs.some(doc => doc.saving ||
    (doc.version !== doc.staged && !doc.draftError));
  const dirty = app.tabs.some(doc => doc.dirty && (doc.draftError || temporary));
  lifecycle.setDirty(pending ? 'pending' : dirty);
  root.render(<Screen app={app}/>);
};
host.onThemeChanged(({dark, values}) => {
  app.dark = dark;
  for (const [name, value] of Object.entries(values)) container.style.setProperty('--v5-' + name, value);
  document.body.classList.toggle('dark', dark);
  for (const doc of app.tabs) doc.editor?.theme?.(dark);
  app.render();
});
lifecycle.onBeforeClose(() => app.pendingChanges());
document.addEventListener('keydown', e => app.shortcut(e), true);
document.addEventListener('dragover', e => e.preventDefault());
for (const event of ['drop', 'paste']) document.addEventListener(event, e => app.filesEvent(e, app.active), true);
document.addEventListener('visibilitychange', () => { if (document.hidden) app.pendingChanges(); });
app.run(async () => {
  Object.assign(app.prefs, await storage.layout());
  app.render();
});
app.run(() => app.init());
