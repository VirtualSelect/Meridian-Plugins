import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

const idPattern = /^[a-f0-9-]{36}$/;
const check = (ok, message = '服务器配置无效。') => {
  if (!ok) throw new Error(message);
};
function text(value, max = 128) {
  if (value == null) return '';
  check(typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value));
  return value.trim();
}
function number(value, min, max) {
  check(Number.isInteger(value) && value >= min && value <= max, '端口或连接时间超出范围。');
  return value;
}
function address(value) {
  const host = text(value, 253).toLowerCase();
  check(
    isIP(host) || host.split('.').every((part) => /^[a-z0-9_][a-z0-9_-]{0,62}$/i.test(part)),
    '请填写有效的 IP 或主机名。'
  );
  return host;
}
function normalize(row) {
  const { id, kind } = row;
  check(idPattern.test(id) && ['host', 'group', 'credential'].includes(kind));
  if (row.deleted === true) return { id, kind, deleted: true };
  const name = text(row.name);
  check(name, '请填写名称。');
  if (kind === 'credential') {
    check(['password', 'key'].includes(row.method));
    const sync = row.method === 'password' && row.sync === true;
    if (sync) check(typeof row.password === 'string' && row.password.length > 0 && row.password.length <= 4096);
    return { id, kind, name, method: row.method, sync, ...(sync && { password: row.password }) };
  }
  const color = text(row.color, 7);
  check(!color || /^#[a-f0-9]{6}$/i.test(color));
  const base = {
    id,
    kind,
    name,
    color,
    group: text(row.group),
    username: text(row.username),
    credential: text(row.credential),
  };
  if (kind === 'group') return base;
  return {
    ...base,
    host: address(row.host),
    port: number(row.port ?? 22, 1, 65535),
    keepalive: number(row.keepalive ?? 30, 0, 3600),
    timeout: number(row.timeout ?? 15, 1, 180),
    theme: ['light', 'dark'].includes(row.theme) ? row.theme : 'auto',
    note: text(row.note, 1024),
    tags: text(row.tags, 256),
    favorite: row.favorite === true,
  };
}

export function validateDirectory(rows) {
  check(rows && typeof rows === 'object' && !Array.isArray(rows));
  const clean = {};
  for (const [id, entry] of Object.entries(rows)) {
    check(entry && entry.id === id);
    clean[id] = normalize(entry);
  }
  for (const item of Object.values(clean)) {
    if (item.deleted) continue;
    const seen = new Set([item.id]);
    for (let parent = item.group; parent; parent = clean[parent].group) {
      check(!seen.has(parent) && clean[parent]?.kind === 'group' && !clean[parent].deleted, '分组不存在或形成循环。');
      seen.add(parent);
    }
    if (item.credential) {
      const credential = clean[item.credential];
      check(credential?.kind === 'credential' && !credential.deleted, '关联的凭据不存在，请重新选择。');
    }
  }
  return clean;
}

function inherited(item, rows) {
  let { username, credential, color } = item;
  for (let group = rows[item.group]; group; group = rows[group.group]) {
    username ||= group.username;
    credential ||= group.credential;
    color ||= group.color;
  }
  return { username, credential, color };
}

export function directory(vault, prompt) {
  let rows = validateDirectory(vault.get('records') || {});
  const secrets = () => vault.get('local') || {};
  const recent = () => vault.get('recent') || {};
  function accept(records, local = secrets()) {
    const next = validateDirectory(records);
    for (const [id, value] of Object.entries(local)) {
      if (next[id]?.deleted || next[id]?.method !== value.method) delete local[id];
    }
    vault.transaction(() => {
      vault.set('records', next);
      vault.set('local', local);
    });
    rows = next;
  }
  function snapshot() {
    const local = secrets(),
      times = recent();
    return Object.values(rows)
      .filter((row) => !row.deleted)
      .map(({ password, ...row }) => {
        if (row.kind === 'credential') return { ...row, bound: !!password || !!local[row.id] };
        return { ...row, effective: inherited(row, rows), recent: times[row.id] || 0 };
      });
  }
  async function save(row) {
    const id = row.id || randomUUID();
    const before = rows[id];
    check(
      !row.deleted && (!row.id || (before && !before.deleted && before.kind === row.kind)),
      '记录已变更，请刷新。'
    );
    const local = secrets();
    if (row.kind === 'credential') {
      const old = before?.method === row.method && before;
      if (old?.sync && !row.sync) local[id] = { method: old.method, password: old.password };
      if (row.replace || !old || (!old.sync && !local[id])) {
        check(['password', 'key'].includes(row.method));
        const [value, passphrase] = await prompt(row.method, text(row.name));
        check(value, '凭据不能为空。');
        local[id] =
          row.method === 'key' ? { method: 'key', path: value, passphrase } : { method: 'password', password: value };
      }
      row = { ...row, password: old?.sync && !row.replace ? old.password : local[id]?.password };
      if (row.method === 'password' && row.sync) delete local[id];
    }
    const next = normalize({ ...row, id });
    accept({ ...rows, [id]: next }, local);
    return id;
  }
  function remove(id) {
    const item = rows[id];
    check(item && !item.deleted);
    const used = Object.values(rows).filter((row) => !row.deleted && (row.group === id || row.credential === id));
    check(
      !used.length,
      '请先移动或解除关联 · ' +
        used
          .map((x) => x.name)
          .slice(0, 6)
          .join('、')
    );
    accept({ ...rows, [id]: { id, kind: item.kind, deleted: true } });
  }
  function connection(id, preview) {
    const row = preview ? normalize({ ...preview, kind: 'host', id: randomUUID() }) : rows[id];
    check(row && row.kind === 'host' && !row.deleted, '请先选择服务器。');
    if (preview) validateDirectory({ ...rows, [row.id]: row });
    const { username, credential } = inherited(row, rows);
    check(username && credential, '请填写用户名并选择凭据，或设置分组默认值。');
    const ref = rows[credential];
    const secret = ref.sync ? { password: ref.password } : secrets()[credential];
    check(secret, '需要配置凭据 · ' + ref.name);
    return {
      host: row.host,
      port: row.port,
      username,
      credential: ref.name,
      ...secret,
      timeout: row.timeout,
      keepalive: row.keepalive,
    };
  }
  async function trust(config, fingerprint) {
    const address = config.host + ':' + config.port;
    const key = 'trust:' + address;
    const previous = vault.get(key);
    if (previous === fingerprint) return true;
    const details = [
      config.username + '@' + address,
      '凭据 · ' + config.credential,
      previous ? '原指纹 ' + previous : '首次连接，请核对主机指纹',
      '新指纹 ' + fingerprint,
    ].join('\n');
    await prompt(previous ? 'changed' : 'trust', details);
    check(vault.get(key) === previous || vault.get(key) === fingerprint, '指纹记录已变更。');
    vault.set(key, fingerprint);
    return true;
  }
  return {
    save,
    remove,
    snapshot,
    accept,
    connection,
    trust,
    records: () => rows,
    remember(id) {
      vault.set('recent', { ...recent(), [id]: Date.now() });
    },
  };
}
