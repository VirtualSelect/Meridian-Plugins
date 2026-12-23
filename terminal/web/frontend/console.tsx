import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { ChevronDown, ChevronUp, Copy, Maximize, Minus, Plus, Search, X } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import { request, report, subscribe, type Session } from '../protocol/client';
import { useQuestions } from './forms';

const pending = new Map<string, string[]>();
const outputs = new Map<string, Terminal>();
function write(terminal: Terminal, bytes: string) {
  terminal.write(Uint8Array.from(atob(bytes), (char) => char.charCodeAt(0)));
}
subscribe((event) => {
  if (event.type !== 'data') return;
  const term = outputs.get(event.session);
  if (term) return write(term, event.data);
  const queue = pending.get(event.session) || [];
  if (queue.length < 256) queue.push(event.data);
  pending.set(event.session, queue);
});

function resize(term: Terminal, session: string) {
  request({ action: 'resize', session, rows: term.rows, cols: term.cols }).catch(report);
}
export function Console({
  item,
  active,
  theme,
  font,
  setFont,
  reconnect,
}: {
  item: Session;
  active: boolean;
  theme?: string;
  font: number;
  setFont(size: number): void;
  reconnect(): void;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const [find, showFind] = useState(false);
  const [dimensions, setDimensions] = useState('');
  const [query, setQuery] = useState('');
  const addons = useRef<{ term: Terminal; search: SearchAddon; fit: FitAddon }>();
  const { ask, popup } = useQuestions();
  const session = item.session;
  const copy = () => {
    const text = addons.current?.term.getSelection();
    if (text) request({ action: 'copy', text }).catch(report);
  };
  useEffect(() => {
    const node = pane.current!;
    const term = new Terminal({
      scrollback: 5000,
      fontSize: font,
      cursorBlink: true,
      fontFamily: 'Cascadia Mono, Consolas, Microsoft YaHei UI, monospace',
      allowProposedApi: false,
    });
    const fit = new FitAddon(),
      search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    addons.current = { term, fit, search };
    term.open(node);
    outputs.set(session, term);
    for (const part of pending.get(session) || []) write(term, part);
    pending.delete(session);
    let sending = Promise.resolve();
    term.onData((data) => {
      sending = sending
        .then(async () => {
          for (let offset = 0; offset < data.length; offset += 32000) {
            await request({ action: 'input', session, data: data.slice(offset, offset + 32000) });
          }
        })
        .catch(report);
    });
    term.attachCustomKeyEventHandler((event) => {
      if (!event.metaKey && !(event.ctrlKey && event.shiftKey)) return true;
      if (event.code === 'KeyF' || event.code === 'KeyC') {
        if (event.type === 'keydown') event.code === 'KeyF' ? showFind(true) : copy();
        return false;
      }
      return true;
    });
    function paste(event: ClipboardEvent) {
      const text = event.clipboardData?.getData('text/plain');
      if (!text || !/[\r\n]/.test(text)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void ask('确认粘贴多行内容', text, { accept: '粘贴' }).then((result) => {
        if (result && outputs.get(session) === term) term.paste(text);
        term.focus();
      });
    }
    node.addEventListener('paste', paste, true);
    const observer = new ResizeObserver(() => {
      if (node.clientWidth && node.clientHeight) fit.fit();
    });
    observer.observe(node);
    return () => {
      outputs.delete(session);
      pending.delete(session);
      observer.disconnect();
      node.removeEventListener('paste', paste, true);
      term.dispose();
    };
  }, [session]);
  useEffect(() => {
    const { term, fit } = addons.current!;
    term.options.disableStdin = !item.connected || !!item.closed;
    term.options.fontSize = font;
    const subscription = subscribe((event) => {
      if (event.type === 'theme') palette();
    });
    function palette() {
      const light = theme === 'light' || (theme !== 'dark' && document.documentElement.dataset.dark !== 'true');
      term.options.theme = light
        ? {
            background: '#fbfcfe',
            foreground: '#182838',
            cursor: '#0b7168',
            selectionBackground: '#bedcfa',
            green: '#147455',
            yellow: '#8a5d10',
            blue: '#2156b3',
          }
        : { background: '#101923', foreground: '#dae7ee', cursor: '#66ddbe', selectionBackground: '#355366' };
      pane.current!.style.backgroundColor = term.options.theme.background || '';
    }
    palette();
    if (active && pane.current?.clientWidth) {
      fit.fit();
      if (!find) term.focus();
    }
    const connected = item.connected && !item.closed;
    if (connected && active) resize(term, session);
    const measure = () => setDimensions(term.cols + '×' + term.rows);
    measure();
    const handler = term.onResize(() => {
      measure();
      if (connected && active) resize(term, session);
    });
    return () => {
      handler.dispose();
      subscription();
    };
  }, [active, font, find, item.connected, item.closed, theme, session]);
  return (
    <section className="console" hidden={!active}>
      <header className="console-bar">
        <span className="ellipsis">
          {item.username}@{item.host} · {item.port}
        </span>
        <span className="muted">{dimensions}</span>
        <span className="grow" />
        {find && (
          <div className="row">
            <input
              aria-label="查找终端文本"
              placeholder="查找"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addons.current?.search.findNext(query);
                if (e.key === 'Escape') showFind(false);
              }}
            />
            <button title="上一个" onClick={() => addons.current?.search.findPrevious(query)}>
              <ChevronUp />
            </button>
            <button title="下一个" onClick={() => addons.current?.search.findNext(query)}>
              <ChevronDown />
            </button>
          </div>
        )}
        <button title="搜索终端" onClick={() => showFind(!find)}>
          {find ? <X /> : <Search />}
        </button>
        <button title="复制所选内容" onClick={copy}>
          <Copy />
        </button>
        <button title="缩小字体" disabled={font <= 10} onClick={() => setFont(font - 1)}>
          <Minus />
        </button>
        <button title="放大字体" disabled={font >= 32} onClick={() => setFont(font + 1)}>
          <Plus />
        </button>
        <button title="切换全屏" onClick={() => request({ action: 'fullscreen' }).catch(report)}>
          <Maximize />
        </button>
      </header>
      <div className="screen" ref={pane} />
      {item.closed && (
        <div className="reconnect">
          连接已断开<button onClick={reconnect}>重新连接</button>
        </div>
      )}
      {popup}
    </section>
  );
}
