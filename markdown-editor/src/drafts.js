import { newId } from './file-system.js';
import { host, storage } from '../../web-sdk/client.js';

const { desktop, temporary } = host.getInfo();
export { temporary };
export const recentFiles = storage.recent;
export const drafts = (action, id, expected, draft) => {
  if (action === 'put') return storage.set(draft, expected);
  if (action === 'delete') return storage.delete(id, expected);
  if (action === 'list') return storage.list();
  return storage.get(id);
};

// Serialize writes and deletes per tab. A slow draft can't resurrect a file
// after a successful explicit save or an intentional discard.
export function flushDraft(doc, discard = false) {
  clearTimeout(doc.timer);
  const { version, id, name, text, images, baseline, bom, eol, mode } = doc;
  const remove = discard || !doc.dirty;
  const perform = async () => {
    if (remove) {
      if (doc.token) await drafts('delete', id, doc.token);
      doc.token = null;
    } else {
      const token = newId();
      const draft = { id, name, text, images, baseline, bom, eol, mode, token, updated: Date.now() };
      if (!desktop && !temporary && doc.handle) {
        draft.handle = doc.handle;
        draft.directory = doc.directory;
        draft.root = doc.root;
      }
      await drafts('put', id, doc.token ?? null, draft);
      doc.token = token;
    }
    doc.staged = version;
    doc.lastStaged = Date.now();
    doc.draftError = '';
  };
  doc.queue = (doc.queue || Promise.resolve()).catch(() => {}).then(perform);
  return doc.queue;
}
