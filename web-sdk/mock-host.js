// Import in a test before the SDK client. Unsupported methods fail closed.
export function mockHost(overrides = {}) {
  const rows = new Map();
  const methods = {
    'storage.get': ({ id }) => rows.get(id),
    'storage.list': () => Array.from(rows.values()),
    'storage.set'({ id, value, expected }) {
      if ((rows.get(id)?.token ?? null) !== expected) throw Error('conflict');
      rows.set(id, structuredClone(value));
      return true;
    },
    'storage.delete'({ id, expected }) {
      if (rows.get(id)?.token !== expected) throw Error('conflict');
      return rows.delete(id);
    },
    ...overrides,
  };
  const info = { webApiVersion: 1, id: 'web-test', version: '1.0.0', hostVersion: '1.25.4',
    platform: 'web', desktop: false, temporary: false, open: false, save: false, directory: false,
    theme: { dark: false, values: {} } };
  return {
    getInfo: () => info,
    onThemeChanged(fn) { fn(info.theme); return () => {}; },
    async call(name, args = {}) {
      if (!Object.hasOwn(methods, name)) throw Error('Unsupported capability: ' + name);
      return methods[name](args);
    },
  };
}
