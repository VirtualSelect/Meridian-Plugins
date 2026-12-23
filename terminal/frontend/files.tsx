import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Ban,
  Check,
  Download,
  FileText,
  Folder,
  FolderPlus,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { request, notice, report, subscribe, type Session } from '../protocol/client';
import { useQuestions } from './forms';

interface Entry {
  name: string;
  directory: boolean;
  link: boolean;
  mode: string;
  modified: number;
  size: number;
}
interface Listing {
  path: string;
  files: Entry[];
}
type Job = {
  session: string;
  transfer: string;
  file?: File;
  name: string;
  path: string;
  size: number;
  overwrite: boolean;
  state: '等待' | '传输中' | '完成' | '取消' | '失败';
  received: number;
  error?: string;
};
const jobs: Job[] = [];
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());
const active = (job: Job) => job.state === '等待' || job.state === '传输中';
export const transferring = (session: string) => jobs.some((job) => job.session === session && active(job));
export function clearTransfers(session: string) {
  for (const job of jobs.filter((item) => item.session === session)) {
    if (active(job)) job.state = '取消';
    jobs.splice(jobs.indexOf(job), 1);
  }
  notify();
}
function pump() {
  while (jobs.filter((job) => job.state === '传输中').length < 2) {
    const job = jobs.find((item) => item.state === '等待');
    if (!job) break;
    job.state = '传输中';
    const { transfer, path, session, file, name, size, overwrite } = job;
    request({ action: file ? 'upload' : 'download', transfer, path, session, name, size, overwrite }, file)
      .then(
        () => {
          job.state = '完成';
          job.received = size;
          job.file = undefined;
          window.dispatchEvent(new CustomEvent('transferred', { detail: session }));
        },
        (error) => {
          if (job.state !== '取消') {
            job.state = '失败';
            job.error = error.message;
          }
        }
      )
      .finally(pump);
  }
  notify();
}
subscribe((event) => {
  if (event.type !== 'progress') return;
  const job = jobs.find((item) => item.transfer === event.transfer);
  if (job) {
    job.received = event.received;
    notify();
  }
});
function format(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}
function Transfers({ session }: { session: string }) {
  const [, update] = useState(0);
  useEffect(() => {
    const render = () => update((i) => i + 1);
    listeners.add(render);
    return () => {
      listeners.delete(render);
    };
  }, []);
  return (
    <div className="transfers">
      {jobs
        .filter((job) => job.session === session)
        .map((job) => (
          <div className="row job" key={job.transfer}>
            <span className="ellipsis">{job.name}</span>
            <progress max={job.size || 1} value={job.received} />
            <small>
              {job.error || job.state} · {format(job.received)} / {format(job.size)}
            </small>
            {active(job) ? (
              <button
                title="取消传输"
                onClick={() => {
                  const running = job.state === '传输中';
                  job.state = '取消';
                  if (running)
                    void request({ session, transfer: job.transfer, action: 'cancelTransfer' }).catch(report);
                  notify();
                }}
              >
                <Ban />
              </button>
            ) : job.state === '完成' ? (
              <Check />
            ) : (
              <button
                title="重试"
                onClick={() => {
                  Object.assign(job, { state: '等待', error: '', transfer: crypto.randomUUID(), received: 0 });
                  pump();
                }}
              >
                <RotateCcw />
              </button>
            )}
          </div>
        ))}
    </div>
  );
}

export function Files({ item }: { item: Session }) {
  const { session } = item;
  const [tab, selectTab] = useState('文件管理');
  const [height, setHeight] = useState(215);
  const [listing, setListing] = useState<Listing>({ path: '.', files: [] });
  const [value, setValue] = useState('.');
  const [chosen, select] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [loading, busy] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const { ask, popup } = useQuestions();
  const { path, files } = listing;
  const join = (name: string) => path.replace(/\/$/, '') + '/' + name;
  const current = files.filter((item) => chosen.includes(item.name));
  const canDownload = current.length > 0 && current.every((entry) => !entry.directory);
  async function refresh(dir = path) {
    const index = ++sequence.current;
    busy(true);
    setError('');
    try {
      const result = await request<Listing>({ action: 'listFiles', session, path: dir });
      if (sequence.current !== index) return;
      result.files.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
      setListing(result);
      setValue(result.path);
      select([]);
    } catch (e) {
      if (sequence.current === index) setError((e as Error).message);
    } finally {
      if (sequence.current === index) busy(false);
    }
  }
  useEffect(() => {
    if (tab === '文件管理') void refresh();
  }, [tab]);
  useEffect(() => {
    const updated = (event: Event) => {
      if ((event as CustomEvent).detail === session) void refresh();
    };
    window.addEventListener('transferred', updated);
    return () => window.removeEventListener('transferred', updated);
  }, [session, path]);
  async function mutate(action: 'rename' | 'mkdir' | 'delete') {
    const first = current[0];
    if (action === 'delete') {
      const choice = await ask('删除所选文件或空目录？', chosen.join('\n'), { danger: true, accept: '确认删除' });
      if (!choice) return;
      try {
        for (const entry of current)
          await request({ action, session, path, name: entry.name, directory: entry.directory, confirmed: true });
      } finally {
        await refresh();
      }
    } else {
      const name = await ask(action === 'rename' ? '重命名' : '新建目录', path, {
        initial: action === 'rename' ? first.name : '',
      });
      if (!name) return;
      await request({ action, session, path, name: action === 'rename' ? first.name : name, next: name });
      await refresh();
    }
  }
  async function queue(selected: (Entry | File)[]) {
    for (const entry of selected) {
      const file = entry instanceof File ? entry : undefined;
      let { name } = entry;
      let overwrite = false;
      if (file && (await request<boolean>({ session, path, name, action: 'exists' }))) {
        const choice = await ask('远端存在同名文件', name + '\n取消可跳过此文件。', {
          accept: '确认覆盖',
          alternative: '重命名',
          danger: true,
        });
        if (!choice) continue;
        if (choice === 'alternative') {
          const renamed = await ask('上传为', path, { initial: name });
          if (!renamed) continue;
          name = renamed;
        } else overwrite = true;
      }
      jobs.push({
        session,
        path,
        name,
        file,
        overwrite,
        size: entry.size,
        received: 0,
        transfer: crypto.randomUUID(),
        state: '等待',
      });
      pump();
    }
    selectTab('传输队列');
  }
  return (
    <section
      className={'files' + (drag ? ' drag' : '')}
      style={{ height: tab ? height : 36 }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) queue([...e.dataTransfer.files]).catch(report);
      }}
    >
      <div
        className="split"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            const rect = e.currentTarget.parentElement!.getBoundingClientRect();
            setHeight(Math.max(120, Math.min(window.innerHeight * 0.58, rect.bottom - e.clientY)));
          }
        }}
      />
      <nav>
        {['文件管理', '传输队列', '连接信息'].map((name) => (
          <button key={name} aria-pressed={tab === name} onClick={() => selectTab(tab === name ? '' : name)}>
            {name}
          </button>
        ))}
      </nav>
      {tab === '文件管理' && (
        <>
          <div className="file-bar">
            <button title="上级目录" onClick={() => refresh(join('..'))}>
              <ArrowUp />
            </button>
            <input
              value={value}
              aria-label="远程路径"
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void refresh(value);
              }}
            />
            <button title="刷新" onClick={() => refresh()}>
              <RefreshCw />
            </button>
            <button title="新建目录" onClick={() => mutate('mkdir').catch(report)}>
              <FolderPlus />
            </button>
            <button title="重命名" disabled={chosen.length !== 1} onClick={() => mutate('rename').catch(report)}>
              <Pencil />
            </button>
            <button title="删除" disabled={!chosen.length} onClick={() => mutate('delete').catch(report)}>
              <Trash2 />
            </button>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                queue(Array.from(e.target.files || [])).catch(report);
                e.target.value = '';
              }}
            />
            <button title="上传" onClick={() => input.current?.click()}>
              <Upload />
              上传
            </button>
            <button title="下载" disabled={!canDownload} onClick={() => queue(current).catch(report)}>
              <Download />
              下载
            </button>
          </div>
          <div className="scroll">
            {loading || error || !files.length ? (
              <p className="empty">{loading ? '读取目录中…' : error || '空目录，拖入文件上传'}</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>大小</th>
                    <th>修改时间</th>
                    <th>权限</th>
                  </tr>
                </thead>
                <tbody>
                  {files.map((entry) => {
                    const { name, directory } = entry;
                    return (
                      <tr
                        key={name}
                        aria-selected={chosen.includes(name)}
                        onClick={(e) =>
                          select(
                            e.ctrlKey
                              ? [...chosen.filter((n) => n !== name), ...(chosen.includes(name) ? [] : [name])]
                              : [name]
                          )
                        }
                        onDoubleClick={() => (directory ? refresh(join(name)) : queue([entry]).catch(report))}
                      >
                        <td>
                          <div className="row">
                            <input
                              type="checkbox"
                              aria-label={name}
                              checked={chosen.includes(name)}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) =>
                                select(e.target.checked ? [...chosen, name] : chosen.filter((n) => n !== name))
                              }
                            />
                            {directory ? <Folder /> : <FileText />}
                            <span className="ellipsis">{name}</span>
                          </div>
                        </td>
                        <td>{directory ? '—' : format(entry.size)}</td>
                        <td>{new Date(entry.modified).toLocaleString()}</td>
                        <td>{entry.mode}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
      {tab === '传输队列' && <Transfers session={session} />}
      {tab === '连接信息' && (
        <p className="message">
          {item.username}@{item.host} · 端口 {item.port} · SSH2 · UTF-8
        </p>
      )}
      {popup}
    </section>
  );
}
