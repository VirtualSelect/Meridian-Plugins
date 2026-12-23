export type Kind = 'group' | 'credential' | 'host';
export interface Item {
  id: string;
  kind: Kind;
  name: string;
  group?: string;
  username?: string;
  credential?: string;
  color?: string;
  host?: string;
  port?: number;
  tags?: string;
  note?: string;
  favorite?: boolean;
  recent?: number;
  method?: 'password' | 'key';
  sync?: boolean;
  bound?: boolean;
  keepalive?: number;
  timeout?: number;
  theme?: string;
  effective?: { credential: string; username: string; color: string };
}
export interface Session {
  session: string;
  hostId: string;
  username: string;
  host: string;
  port: number;
  connected?: boolean;
  closed?: boolean;
}
export interface Sync {
  label: string;
  conflicts?: string[];
  revision?: number;
  retry?: boolean;
}
export interface Status {
  records: Item[];
  sync: Sync;
  sessions: Session[];
  id?: string;
}
export type Body = { action: string; [field: string]: unknown };
export interface PaneLayout {
  open: boolean;
  drawer: boolean;
  sidebarWidth: number;
  sidebarMin: number;
  sidebarMax: number;
  resizable: boolean;
  collapsible: boolean;
}
export type EventData = Session &
  Status & {
    type: string;
    layout: PaneLayout;
    titled?: boolean;
    data: string;
    transfer: string;
    received: number;
    font: number;
    values: Record<string, string>;
  };
export type Ask = (
  title: string,
  description: string,
  options?: { initial?: string; accept?: string; alternative?: string; danger?: boolean }
) => Promise<string | null>;

let port: MessagePort;
let serial = 0;
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
const subscribers = new Set<(data: EventData) => void>();

export function subscribe(listener: (data: EventData) => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
export function attach(channel: MessagePort) {
  port = channel;
  port.onmessage = ({ data }) => {
    if (data.id && typeof data.id === 'number') {
      const item = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) item?.reject(Error(data.error));
      else item?.resolve(data.value);
      return;
    }
    for (const listener of subscribers) listener(data);
  };
}
export function request<T = Status>(body: Body, file?: File): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve: (value) => resolve(value as T), reject });
    port.postMessage({ id, body, file });
  });
}
export function notice(message: string) {
  window.dispatchEvent(new CustomEvent('notice', { detail: message }));
}
export function report(error: unknown) {
  notice(error instanceof Error ? error.message : '操作失败，请重试。');
}
export function groupPath(group: string | undefined, items: Item[]) {
  const parts: string[] = [];
  while (group) {
    const row = items.find((i) => i.id === group);
    if (!row || parts.length > items.length) break;
    parts.unshift(row.name);
    group = row.group;
  }
  return parts.join(' / ');
}
export function references(item: Item, rows: Item[]) {
  return rows.filter((h) => h.group === item.id || h.credential === item.id || h.effective?.credential === item.id);
}
