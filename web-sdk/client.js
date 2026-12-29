const bridge = globalThis.MeridianWeb;
if (bridge?.getInfo().webApiVersion !== 1) throw Error('需要 Meridian Web SDK 1');
export const host = {
  getInfo: bridge.getInfo,
  onThemeChanged: bridge.onThemeChanged,
  script: bridge.script, style: bridge.style, text: bridge.text,
};
export const lifecycle = { setDirty: bridge.setDirty, onBeforeClose: bridge.onBeforeClose };
const call = bridge.call;
export const files = {
  open: (multiple = false) => call('files.open', { multiple }),
  read: file => call('files.read', { file }),
  same: (file, other) => call('files.same', { file, other }),
  save: (file, expected, bytes) => call('files.save', { file, expected, bytes }),
  saveAs: (name, start) => call('files.saveAs', { name, start }),
};
export const directory = {
  choose: start => call('directory.choose', { start }),
  list: folder => call('directory.list', { folder }),
  parent: (root, file) => call('directory.parent', { root, file }),
  readAsset: (folder, root, src) => call('directory.readAsset', { folder, root, src }),
  writeAsset: (folder, images) => call('directory.writeAsset', { folder, images }),
};
export const storage = {
  get: id => call('storage.get', { id }),
  set: (value, expected = null) => call('storage.set', { id: value.id, value, expected }),
  delete: (id, expected) => call('storage.delete', { id, expected }),
  list: () => call('storage.list'),
  recent: entry => call('storage.recent', { entry }),
  layout: layout => call('storage.layout', { layout }),
};
export const clipboard = { write: (text, html) => call('clipboard.write', { text, html }) };
export const output = {
  download: (name, bytes) => call('export.download', { name, bytes }),
  print: (name, html, css) => call('export.print', { name, html, css }),
};
