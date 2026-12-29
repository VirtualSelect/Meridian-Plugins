export interface Reference {
  readonly ref: string;
  readonly kind: 'file' | 'directory';
  readonly name: string;
}
export interface Theme { dark: boolean; values: Record<string, string> }
export interface HostInfo {
  id: string; webApiVersion: 1; version: string; hostVersion: string; platform: 'windows' | 'web';
  theme: Theme; desktop: boolean;
  temporary: boolean; open: boolean; save: boolean; directory: boolean;
}
export interface Entry {
  id: string; token: string; updated: number; name: string;
  handle?: Reference; root?: Reference; directory?: Reference;
  [key: string]: unknown;
}
export interface Recent { id: string; name: string; handle: Reference; root?: Reference; directory?: Reference }
export const host: {
  getInfo(): HostInfo;
  onThemeChanged(callback: (theme: Theme) => void): () => void;
  script(path: string, id?: string): void;
  style(path: string, id?: string, href?: string): void;
  text(path: string): string;
};
export const lifecycle: {
  setDirty(state: boolean | 'pending'): void;
  onBeforeClose(callback: () => void): void;
};
export const files: {
  open(multiple?: boolean): Promise<Reference[]>;
  read(file: Reference): Promise<File>;
  same(file: Reference, other: Reference): Promise<boolean>;
  save(file: Reference, expected: string, bytes: Uint8Array): Promise<string>;
  saveAs(name: string, start?: Reference): Promise<Reference>;
};
export const directory: {
  choose(start?: Reference): Promise<Reference>;
  list(folder: Reference): Promise<Reference[]>;
  parent(root: Reference, file: Reference): Promise<Reference | undefined>;
  readAsset(folder: Reference, root: Reference | undefined, src: string): Promise<string | undefined>;
  writeAsset(folder: Reference, images: Record<string,string>): Promise<void>;
};
export const storage: {
  list(): Promise<Pick<Entry, 'id' | 'name' | 'updated'>[]>;
  get(id: string): Promise<Entry | null | undefined>;
  set(value: Entry, expected?: string | null): Promise<boolean>;
  delete(id: string, expected: string): Promise<boolean>;
  recent(entry?: Recent | null): Promise<Recent[]>;
  layout(layout?: Record<string, unknown>): Promise<Record<string, unknown> | null | undefined>;
};
export const clipboard: { write(text: string, html?: string): Promise<void> };
export const output: {
  print(name: string, html: string, css: string): Promise<void>;
  download(name: string, bytes: BlobPart): Promise<void>;
};
