import { useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyRound, X } from 'lucide-react';
import { groupPath, request, notice, references, type Ask, type Item, type Status } from '../protocol/client';

export function Dialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button className="icon" title="关闭" onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  );
}

type Question = {
  title: string;
  description: string;
  options: NonNullable<Parameters<Ask>[2]>;
  finish(value: string | null): void;
};
export function useQuestions() {
  const [question, set] = useState<Question>();
  const ask: Ask = (title, description, options = {}) =>
    new Promise((resolve) => {
      set({
        title,
        description,
        options,
        finish(value) {
          set(undefined);
          resolve(value);
        },
      });
    });
  if (!question) return { ask, popup: null };
  const { title, description, options, finish } = question;
  const popup = (
    <Dialog title={title} close={() => finish(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          finish(options.initial == null ? 'ok' : String(new FormData(e.currentTarget).get('value')));
        }}
      >
        <p className="message">{description}</p>
        {options.initial != null && (
          <input name="value" aria-label={title} autoFocus required defaultValue={options.initial} />
        )}
        <footer>
          <button type="button" onClick={() => finish(null)}>
            取消
          </button>
          {options.alternative && (
            <button type="button" onClick={() => finish('alternative')}>
              {options.alternative}
            </button>
          )}
          <button className={options.danger ? 'danger' : 'primary'}>{options.accept || '确定'}</button>
        </footer>
      </form>
    </Dialog>
  );
  return { ask, popup };
}

export type Draft = Partial<Item> & Pick<Item, 'kind'>;
const colors = ['', '#1d9481', '#4382db', '#c3633c', '#c54156', '#8865c6', '#c49730'];
export function Editor({
  initial,
  items,
  saved,
  close,
}: {
  initial: Draft;
  items: Item[];
  saved(value: Status): void;
  close(): void;
}) {
  const [row, setRow] = useState<Draft>({ method: 'password', ...initial });
  const [replace, setReplace] = useState(false);
  const [creating, setCreating] = useState(false);
  const [problem, error] = useState('');
  const [busy, setBusy] = useState(false);
  const host = row.kind === 'host',
    credential = row.kind === 'credential';
  const group = items.find((x) => x.id === row.group);
  const inherited = items.find((x) => x.id === group?.effective?.credential);
  const label = { host: '连接', group: '分组', credential: '凭据' }[row.kind];
  function field(key: keyof Item, title: string, placeholder = '', value = '', number = false) {
    return (
      <label>
        {title}
        <input
          type={number ? 'number' : 'text'}
          autoFocus={key === 'name'}
          required={key === 'name' || key === 'host'}
          maxLength={key === 'note' ? 1024 : 128}
          value={String(row[key] ?? value)}
          placeholder={placeholder}
          onChange={(e) => setRow({ ...row, [key]: number ? Number(e.target.value) : e.target.value })}
        />
      </label>
    );
  }
  async function submit(test: boolean) {
    setBusy(true);
    error('');
    try {
      if (test) {
        await request({ action: 'test', preview: row });
        error('连接成功，身份验证通过。');
      } else {
        const action = { host: 'saveHost', group: 'saveGroup', credential: 'saveCredential' }[row.kind];
        const data = await request({
          action,
          row: { ...row, replace: replace || (row.method !== initial.method && !!initial.method) },
        });
        saved(data);
        notice('已保存' + label);
        close();
      }
    } catch (e) {
      error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={(row.id ? '编辑' : '新建') + label} close={() => !busy && close()}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(false);
        }}
      >
        <fieldset disabled={busy}>
          {field('name', '名称', host ? '例如 生产服务器 01' : label + '名称')}
          {credential ? (
            <>
              <label>
                认证方式
                <select
                  value={row.method}
                  onChange={(e) => setRow({ ...row, method: e.target.value as Item['method'], sync: false })}
                >
                  <option value="password">密码</option>
                  <option value="key">SSH 私钥</option>
                </select>
              </label>
              {row.method === 'password' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!row.sync}
                    onChange={(e) => setRow({ ...row, sync: e.target.checked })}
                  />
                  加密同步密码到同账号设备
                </label>
              )}
              {row.id && row.bound && (
                <label className="check">
                  <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                  重新设置本机凭据
                </label>
              )}
              <p>
                {row.method === 'key'
                  ? '保存时在本机选择私钥并输入密钥口令，私钥由当前电脑管理。'
                  : '新增或重设时，在 Meridian 安全窗口输入密码。'}
              </p>
              {row.id && (
                <p>
                  已关联 ·{' '}
                  {references(row as Item, items)
                    .map((x) => x.name)
                    .join('、') || '暂无'}
                </p>
              )}
            </>
          ) : (
            <>
              <label>
                所属分组
                <select value={row.group || ''} onChange={(e) => setRow({ ...row, group: e.target.value })}>
                  <option value="">未分组</option>
                  {items
                    .filter((x) => x.kind === 'group' && x.id !== row.id)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {groupPath(x.id, items)}
                      </option>
                    ))}
                </select>
              </label>
              {host && (
                <div className="columns address">
                  {field('host', '服务器地址', 'IP 或主机名')}
                  {field('port', '端口', '', '22', true)}
                </div>
              )}
              {field('username', host ? '用户名' : '默认用户名', group?.effective?.username || 'SSH 登录用户名')}
              <label>
                {host ? '登录凭据' : '默认凭据'}
                <span className="row">
                  <select
                    value={row.credential || ''}
                    onChange={(e) => setRow({ ...row, credential: e.target.value })}
                  >
                    <option value="">{inherited ? '继承 · ' + inherited.name : '请选择凭据'}</option>
                    {items
                      .filter((x) => x.kind === 'credential')
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                          {x.bound ? '' : '（需要绑定）'}
                        </option>
                      ))}
                  </select>
                  <button type="button" onClick={() => setCreating(true)}>
                    <KeyRound />
                    新建凭据
                  </button>
                </span>
              </label>
              <div className="row">
                标识颜色
                {colors.map((color) => (
                  <button
                    type="button"
                    key={color}
                    className="swatch"
                    title={color || '使用默认颜色'}
                    aria-pressed={(row.color || '') === color}
                    style={{ background: color || 'var(--line)' }}
                    onClick={() => setRow({ ...row, color })}
                  />
                ))}
              </div>
              {host && (
                <>
                  <div className="columns">
                    {field('tags', '标签', '使用逗号分隔')}
                    {field('note', '备注')}
                  </div>
                  <details>
                    <summary>高级设置</summary>
                    <div className="columns">
                      {field('keepalive', '连接保活（秒）', '', '30', true)}
                      {field('timeout', '连接超时（秒）', '', '15', true)}
                    </div>
                    <div className="columns">
                      <label>
                        字符编码
                        <input value="UTF-8" readOnly />
                      </label>
                      <label>
                        终端配色
                        <select
                          value={row.theme || 'auto'}
                          onChange={(e) => setRow({ ...row, theme: e.target.value })}
                        >
                          <option value="auto">跟随工作台</option>
                          <option value="dark">深色</option>
                          <option value="light">浅色</option>
                        </select>
                      </label>
                    </div>
                  </details>
                </>
              )}
            </>
          )}
        </fieldset>
        {problem && <p role="status">{problem}</p>}
        <footer>
          {host && (
            <button type="button" disabled={busy} onClick={() => submit(true)}>
              测试连接
            </button>
          )}
          <span className="grow" />
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy}>
            {busy ? '处理中…' : '保存'}
          </button>
        </footer>
      </form>
      {creating && (
        <Editor
          initial={{ kind: 'credential' }}
          items={items}
          close={() => setCreating(false)}
          saved={(data) => {
            saved(data);
            setRow({ ...row, credential: data.id });
          }}
        />
      )}
    </Dialog>
  );
}
