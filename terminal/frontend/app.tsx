import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  Clock3,
  Copy,
  Ellipsis,
  Folder,
  FolderPlus,
  KeyRound,
  PanelLeft,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Star,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import {
  attach,
  groupPath,
  notice,
  references,
  report,
  request,
  subscribe,
  type Item,
  type PaneLayout,
  type Session,
  type Status,
} from '../protocol/client';
import { Dialog, Editor, useQuestions, type Draft } from './forms';
import { Console } from './console';
import { clearTransfers, Files, transferring } from './files';
import { SidebarDivider } from './sidebar';
import './style.css';

function App() {
  const [records, setRecords] = useState<Item[]>([]);
  const [sync, setSync] = useState<Status['sync']>({ label: '正在加载…' });
  const [tabs, setTabs] = useState<Session[]>([]);
  const [active, focus] = useState('');
  const [filter, setFilter] = useState('all');
  const [collapsed, collapse] = useState<string[]>([]);
  const [layout, setLayout] = useState<PaneLayout>();
  const [titled, setTitled] = useState(false);
  const [standaloneOpen, setStandaloneOpen] = useState(true);
  const open = layout?.open ?? standaloneOpen;
  const drawer = layout?.drawer && open;
  function toggleTree() {
    if (layout) request({ action: 'layout', operation: 'toggle' }).catch(report);
    else setStandaloneOpen(!standaloneOpen);
  }
  function dismissTree() {
    if (drawer) request({ action: 'layout', operation: 'dismiss' }).catch(report);
  }
  const [query, search] = useState('');
  const [draft, edit] = useState<Draft>();
  const [settings, configure] = useState(false);
  const [font, changeFont] = useState(14);
  function setFont(size: number) {
    changeFont(size);
    request({ action: 'font', size }).catch(report);
  }
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [connecting, setConnecting] = useState<string[]>([]);
  const [menu, showMenu] = useState<{ item: Item; x: number; y: number }>();
  const [tip, setTip] = useState('');
  const { ask, popup } = useQuestions();
  const hosts = records.filter((x) => x.kind === 'host');
  const groups = records.filter((x) => x.kind === 'group');
  const credentials = records.filter((x) => x.kind === 'credential');
  const online = (id: string) => tabs.some((tab) => tab.hostId === id && !tab.closed && tab.connected);
  const host = (id: string) => records.find((row) => row.id === id);
  const name = (item: Session) => host(item.hostId)?.name || item.host;
  const selected = tabs.find((t) => t.session === active);
  const list = filter === 'credentials';
  const group = groups.find((item) => item.id === filter);
  const current = hosts.filter((row) => {
    if ((filter === 'favorites' && !row.favorite) || (filter === 'recent' && !row.recent)) return false;
    if (group) {
      let parent = row.group;
      while (parent && parent !== filter) parent = host(parent)?.group;
      if (!parent) return false;
    }
    return [row.name, row.host, row.note, row.tags, row.effective?.username]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  });
  if (filter === 'recent') current.sort((a, b) => (b.recent || 0) - (a.recent || 0));
  function update(value: Status) {
    setRecords(value.records);
    setSync(value.sync);
  }
  useLayoutEffect(() => {
    let timeout: number;
    const display = (event: Event) => {
      setTip((event as CustomEvent).detail);
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => setTip(''), 4200);
    };
    window.addEventListener('notice', display);
    const stop = subscribe((event) => {
      switch (event.type) {
        case 'layout':
          setLayout(event.layout);
          break;
        case 'theme': {
          setTitled(!!event.titled);
          const style = document.documentElement.style;
          for (const [name, value] of Object.entries(event.values)) if (value) style.setProperty('--' + name, value);
          const color = getComputedStyle(document.body).backgroundColor.match(/\d+/g)?.map(Number);
          if (color) document.documentElement.dataset.dark = String(color[0] + color[1] + color[2] < 390);
          break;
        }
        case 'status':
          update(event);
          changeFont(event.font || 14);
          setTabs((old) => [
            ...old.filter((t) => t.closed && !event.sessions.some((s) => s.session === t.session)),
            ...event.sessions,
          ]);
          break;
        case 'reset':
          setTabs([]);
          setRecords([]);
          focus('');
          break;
        case 'records':
          update(event);
          break;
        case 'opening':
          setTabs((old) => [...old, event]);
          focus(event.session);
          break;
        case 'connected':
          setTabs((old) => old.map((t) => (t.session === event.session ? event : t)));
          break;
        case 'closed':
          setTabs((old) => old.map((t) => (t.session === event.session ? { ...t, closed: true } : t)));
          break;
        case 'interrupted':
          notice('正在恢复终端显示…');
          break;
      }
    });
    return () => {
      window.removeEventListener('notice', display);
      window.clearTimeout(timeout);
      stop();
    };
  }, []);
  function show(filter: string, dismiss = true) {
    if (dismiss) dismissTree();
    focus('');
    setFilter(filter);
  }
  function context(item: Item, e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    showMenu({
      item,
      x: Math.min(e.clientX, window.innerWidth - 168),
      y: Math.max(4, Math.min(e.clientY, window.innerHeight - 216)),
    });
  }
  async function save(row: Item) {
    update(await request({ action: row.kind === 'group' ? 'saveGroup' : 'saveHost', row }));
  }
  async function remove(item: Item) {
    const used = references(item, records);
    if (used.length) {
      await ask('请先移动或解除关联', used.map((r) => r.name).join('、'));
      return;
    }
    if (
      !(await ask(
        '确认删除' + (item.kind === 'host' ? '连接' : item.kind === 'group' ? '分组' : '凭据') + '？',
        item.name,
        { accept: '删除', danger: true }
      ))
    )
      return;
    update(await request({ action: 'remove', id: item.id }));
    if (filter === item.id) show('all');
  }
  async function connect(id: string) {
    dismissTree();
    setConnecting((old) => [...old, id]);
    setErrors((old) => ({ ...old, [id]: '' }));
    try {
      const item = await request<Session>({ action: 'connect', id });
      focus(item.session);
      setRecords((rows) => rows.map((row) => (row.id === id ? { ...row, recent: Date.now() } : row)));
    } catch (e) {
      setErrors((old) => ({ ...old, [id]: (e as Error).message }));
      report(e);
      setTabs((old) => old.filter((t) => t.hostId !== id || t.connected));
      focus('');
    } finally {
      setConnecting((old) => old.filter((x) => x !== id));
    }
  }
  async function close(item: Session) {
    const session = item.session;
    if (
      transferring(session) &&
      !(await ask('结束会话并取消传输？', name(item), { danger: true, accept: '结束会话' }))
    )
      return;
    if (!item.closed) await request({ action: 'disconnect', session, confirmed: true });
    clearTransfers(session);
    setTabs((old) => old.filter((t) => t.session !== session));
    if (session === active) focus(tabs.filter((t) => t.session !== session).at(-1)?.session || '');
  }
  const add = () => edit({ kind: list ? 'credential' : 'host', group: group?.id });
  function drop(e: React.DragEvent, group: string) {
    e.preventDefault();
    e.stopPropagation();
    const item = host(e.dataTransfer.getData('meridian-item'));
    if (item && item.id !== group) save({ ...item, group }).catch(report);
  }
  function tree(parent = '', level = 0): React.ReactNode {
    return groups
      .filter((item) => item.group === parent)
      .map((item) => {
        const folded = collapsed.includes(item.id);
        const children = hosts.filter((row) => row.group === item.id);
        return (
          <div key={item.id}>
            <div
              className="tree row"
              data-selected={filter === item.id && !active}
              draggable
              style={{ paddingLeft: 4 + 14 * level }}
              onContextMenu={(e) => context(item, e)}
              onDragStart={(e) => e.dataTransfer.setData('meridian-item', item.id)}
              onDrop={(e) => drop(e, item.id)}
              onDragOver={(e) => e.preventDefault()}
            >
              <button
                title={folded ? '展开' : '折叠'}
                onClick={() => collapse(folded ? collapsed.filter((id) => id !== item.id) : [...collapsed, item.id])}
              >
                {folded ? <ChevronRight /> : <ChevronDown />}
              </button>
              <button className="grow" onClick={() => show(item.id)}>
                <Folder color={item.color || undefined} />
                <span className="ellipsis">{item.name}</span>
              </button>
              <button title="分组选项" onClick={(e) => context(item, e)}>
                <Ellipsis />
              </button>
            </div>
            {!folded && (
              <>
                {tree(item.id, level + 1)}
                {children.map((row) => (
                  <button
                    key={row.id}
                    className="tree leaf"
                    title={row.host}
                    style={{ paddingLeft: 34 + 14 * level }}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('meridian-item', row.id)}
                    onContextMenu={(e) => context(row, e)}
                    onClick={() => {
                      const tab = tabs.find((t) => !t.closed && t.hostId === row.id);
                      if (tab) {
                        focus(tab.session);
                        dismissTree();
                      } else show(item.id, false);
                    }}
                    onDoubleClick={() => connect(row.id)}
                  >
                    <i className={online(row.id) ? 'online' : ''} />
                    <span className="ellipsis">{row.name}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        );
      });
  }
  async function synchronize() {
    let choice;
    if (sync.conflicts?.length) {
      const answer = await ask('选择冲突记录的版本', sync.conflicts.join('、'), {
        accept: '保留本机',
        alternative: '使用共享版本',
      });
      if (!answer) return;
      choice = answer === 'ok' ? 'local' : 'shared';
    }
    update(await request({ action: 'sync', choice, revision: sync.revision }));
  }
  const entry = menu?.item;
  return (
    <main
      onClick={() => showMenu(undefined)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        if (menu) showMenu(undefined);
        else if (!draft && !settings && !popup) dismissTree();
      }}
    >
      <header className="top">
        {layout?.collapsible !== false && (
          <button className="icon" title="切换服务器树" aria-expanded={open}
            aria-label={open ? '收起服务器侧栏' : '展开服务器侧栏'} onClick={toggleTree}>
            <PanelLeft />
          </button>
        )}
        {!titled && <h1>服务器管理</h1>}
        <label className="search">
          <Search />
          <input type="search" aria-label="搜索服务器" placeholder="搜索服务器" value={query}
            onChange={(event) => {
              search(event.target.value);
              show('all');
            }}
          />
        </label>
        <span className="grow" />
        <button
          className={'sync' + (sync.conflicts || sync.retry ? ' warn' : '')}
          onClick={() => synchronize().catch(report)}
        >
          <RefreshCw />
          {sync.label}
        </button>
        <button className="icon" title="终端设置" onClick={() => configure(true)}>
          <Settings2 />
        </button>
        <button className="primary" onClick={add}>
          <Plus />
          {list ? '新建凭据' : '新建连接'}
        </button>
      </header>
      <div className="workspace" data-drawer={drawer || undefined}>
        {drawer && <button className="drawer-mask" aria-label="关闭服务器侧栏" onClick={dismissTree} />}
        {open && (
          <aside style={layout && { width: drawer ? Math.max(layout.sidebarWidth, 220) : layout.sidebarWidth }}>
            <button
              aria-pressed={filter === 'all' && !active}
              onClick={() => show('all')}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => drop(e, '')}
            >
              <Server />
              全部服务器<small>{hosts.length}</small>
            </button>
            <button aria-pressed={filter === 'favorites' && !active} onClick={() => show('favorites')}>
              <Star />
              我的收藏
            </button>
            <button aria-pressed={filter === 'recent' && !active} onClick={() => show('recent')}>
              <Clock3 />
              最近连接
            </button>
            <div className="row caption">
              服务器分组
              <span className="grow" />
              <button title="新建分组" onClick={() => edit({ kind: 'group', group: group?.id })}>
                <FolderPlus />
              </button>
            </div>
            <div className="scroll grow">{tree()}</div>
            <button aria-pressed={list && !active} onClick={() => show('credentials')}>
              <KeyRound />
              凭据管理<small>{credentials.length}</small>
            </button>
          </aside>
        )}
        {layout?.resizable && open && !drawer && <SidebarDivider layout={layout} />}
        <section className="body">
          {!!tabs.length && (
            <nav className="tabs">
              <button aria-pressed={!active} onClick={() => focus('')}>
                <Server />
                目录
              </button>
              {tabs.map((tab) => (
                <div
                  key={tab.session}
                  className="row tab"
                  data-selected={active === tab.session}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('terminal-tab', tab.session)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    const source = tabs.find((t) => t.session === e.dataTransfer.getData('terminal-tab'));
                    if (source) {
                      const next = tabs.filter((t) => t !== source);
                      next.splice(tabs.indexOf(tab), 0, source);
                      setTabs(next);
                    }
                  }}
                >
                  <button title={tab.username + '@' + tab.host} onClick={() => focus(tab.session)}>
                    <i className={tab.connected && !tab.closed ? 'online' : ''} />
                    {name(tab)}
                  </button>
                  <button title="复制会话" onClick={() => connect(tab.hostId)}>
                    <Copy />
                  </button>
                  <button
                    title="关闭会话"
                    disabled={!tab.connected && !tab.closed}
                    onClick={() => close(tab).catch(report)}
                  >
                    <X />
                  </button>
                </div>
              ))}
            </nav>
          )}
          {!selected &&
            (list ? (
              <div className="listing">
                <header>
                  <h2>凭据管理</h2>
                </header>
                <table>
                  <thead>
                    <tr>
                      <th>名称</th>
                      <th>认证方式</th>
                      <th>关联服务器</th>
                      <th>存储</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {credentials.map((item) => (
                      <tr key={item.id} onDoubleClick={() => edit(item)}>
                        <td>{item.name}</td>
                        <td>{item.method === 'key' ? 'SSH 私钥' : '密码'}</td>
                        <td>{hosts.filter((x) => x.effective?.credential === item.id).length}</td>
                        <td>{item.bound ? (item.sync ? '加密同步' : '本机') : '需要配置凭据'}</td>
                        <td>
                          <div className="row">
                            <button title="编辑凭据" onClick={() => edit(item)}>
                              <Pencil />
                            </button>
                            <button title="删除凭据" onClick={() => remove(item).catch(report)}>
                              <Trash2 />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!credentials.length && <p className="empty">新建密码或私钥凭据后，可供多个连接复用。</p>}
              </div>
            ) : (
              <div className="listing">
                <header>
                  <h2>
                    {group?.name ||
                      (filter === 'favorites' ? '我的收藏' : filter === 'recent' ? '最近连接' : '全部服务器')}
                  </h2>
                  <span className="muted">{current.length} 台</span>
                  <span className="grow" />
                  <i className="online" />
                  {hosts.filter((item) => online(item.id)).length} 台已连接
                </header>
                {current.length > 0 ? (
                  <table>
                    <thead>
                      <tr>
                        <th>服务器</th>
                        <th>地址</th>
                        <th>用户名</th>
                        <th>状态</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {current.map((item) => {
                        const bound = host(item.effective?.credential || '')?.bound;
                        const opened = tabs.find((t) => t.hostId === item.id && !t.closed);
                        return (
                          <tr
                            key={item.id}
                            draggable
                            onDragStart={(e) => e.dataTransfer.setData('meridian-item', item.id)}
                            onDoubleClick={() => connect(item.id)}
                            onContextMenu={(e) => context(item, e)}
                          >
                            <td>
                              <div className="row">
                                <button
                                  className="star"
                                  title={item.favorite ? '取消收藏' : '收藏'}
                                  onClick={() => save({ ...item, favorite: !item.favorite }).catch(report)}
                                >
                                  <Star
                                    fill={item.favorite ? '#e9a93e' : 'none'}
                                    stroke={item.favorite ? '#e9a93e' : 'currentColor'}
                                  />
                                </button>
                                <span
                                  className="stripe"
                                  style={{ background: item.effective?.color || 'var(--line)' }}
                                />
                                <div className="ellipsis">
                                  <b>{item.name}</b>
                                  <small>
                                    {[groupPath(item.group, records), item.tags, item.note]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </small>
                                </div>
                              </div>
                            </td>
                            <td>
                              {item.host}
                              {item.port !== 22 ? ':' + item.port : ''}
                            </td>
                            <td>{item.effective?.username || '—'}</td>
                            <td title={errors[item.id]}>
                              <div className="row">
                                <i className={online(item.id) ? 'online' : errors[item.id] ? 'error' : ''} />
                                {connecting.includes(item.id)
                                  ? '连接中'
                                  : online(item.id)
                                    ? '已连接'
                                    : errors[item.id]
                                      ? '连接失败'
                                      : !bound
                                        ? '需要配置凭据'
                                        : '未连接'}
                              </div>
                            </td>
                            <td>
                              <div className="row">
                                <button
                                  className="action"
                                  disabled={connecting.includes(item.id)}
                                  onClick={() => (opened ? focus(opened.session) : connect(item.id))}
                                >
                                  {opened ? '进入' : '连接'}
                                </button>
                                <button title="更多操作" onClick={(e) => context(item, e)}>
                                  <Ellipsis />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <div className="empty welcome">
                    <Server size={38} />
                    <h2>{hosts.length ? '没有匹配的服务器' : '添加第一台 Linux 服务器'}</h2>
                    {hosts.length ? (
                      <button
                        onClick={() => {
                          search('');
                          show('all');
                        }}
                      >
                        查看全部
                      </button>
                    ) : (
                      <>
                        <p>填写主机地址并绑定登录凭据，即可打开 SSH 终端和文件管理。</p>
                        <button className="primary" onClick={add}>
                          <Plus />
                          新建连接
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
          {tabs.map((tab) => (
            <div key={tab.session} className="session" hidden={tab.session !== active}>
              <Console
                item={tab}
                active={tab.session === active}
                font={font}
                setFont={setFont}
                theme={host(tab.hostId)?.theme}
                reconnect={async () => {
                  await close(tab);
                  await connect(tab.hostId);
                }}
              />
              {tab.connected && !tab.closed && <Files item={tab} />}
            </div>
          ))}
          {selected && (
            <footer>
              <i className={selected.closed ? '' : 'online'} />
              {selected.closed ? '已断开' : selected.connected ? '已连接' : '正在验证…'}
              <span className="grow" />
              SSH2 · UTF-8
              {!selected.closed && selected.connected && (
                <button onClick={() => close(selected).catch(report)}>
                  <Unplug />
                  断开
                </button>
              )}
            </footer>
          )}
        </section>
      </div>
      {entry && menu && (
        <menu style={{ left: menu.x, top: menu.y }}>
          {entry.kind === 'host' && (
            <button onClick={() => connect(entry.id)}>
              <Plus />
              新建会话
            </button>
          )}
          <button onClick={() => edit(entry)}>
            <Pencil />
            编辑
          </button>
          {entry.kind === 'group' ? (
            <>
              <button onClick={() => edit({ kind: 'host', group: entry.id })}>
                <Plus />
                新建连接
              </button>
              <button onClick={() => edit({ kind: 'group', group: entry.id })}>
                <FolderPlus />
                新建子分组
              </button>
            </>
          ) : (
            <button onClick={() => edit({ ...entry, id: undefined, name: entry.name + ' 副本' })}>
              <Copy />
              复制连接
            </button>
          )}
          <button className="warn" onClick={() => remove(entry).catch(report)}>
            <Trash2 />
            删除
          </button>
        </menu>
      )}
      {draft && <Editor initial={draft} items={records} saved={update} close={() => edit(undefined)} />}
      {settings && (
        <Dialog title="终端设置" close={() => configure(false)}>
          <label>
            字号 · {font}px
            <input type="range" min={10} max={32} value={font} onChange={(e) => setFont(+e.target.value)} />
          </label>
          <p>UTF-8 · 滚动缓存 5,000 行 · Ctrl + Shift + F 搜索 · Ctrl + Shift + C 复制</p>
        </Dialog>
      )}
      {popup}
      {tip && (
        <div className="toast" role="status" onClick={() => setTip('')}>
          {tip}
        </div>
      )}
    </main>
  );
}
window.addEventListener(
  'message',
  (event) => {
    if (event.source !== parent || event.data !== 'meridian-terminal' || !event.ports[0]) return;
    attach(event.ports[0]);
    flushSync(() => createRoot(document.getElementById('root')!).render(<App />));
  },
  { once: true }
);
