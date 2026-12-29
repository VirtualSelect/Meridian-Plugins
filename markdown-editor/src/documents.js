import { files, directory as folders, clipboard, host } from '../../web-sdk/client.js';
import { documentState, dataURL, markdownName, readDocument, encode, newId, download } from './file-system.js';
import { flushDraft, drafts, temporary, recentFiles } from './drafts.js';
import { exportView } from './export.js';

const draftDelay = 1000;
const imageType = /^image\/(png|jpeg|gif|webp)$/;
const cancel = () => { throw new DOMException('已取消', 'AbortError'); };

export class Documents {
  constructor(host) {
    this.host = host;
    this.render = () => {};
    this.tabs = [];
    this.recent = [];
    this.recovery = [];
    this.busy = 0;
    this.sequence = 0;
    this.newTab();
  }

  async init() {
    this.run(async () => {
      this.recent = await recentFiles() || [];
      this.render();
    });
    this.recovery = (await drafts('list')).sort((a, b) => b.updated - a.updated);
    this.render();
  }

  run(task) {
    return (async () => {
      try { return await task(); }
      catch (error) {
        if (error.name !== 'AbortError') this.notify(error.message || '操作失败，请重试。', true);
      }
    })();
  }

  notify(message, error = false) {
    this.notice = { message, error };
    clearTimeout(this.hideNotice);
    this.hideNotice = setTimeout(() => { this.notice = null; this.render(); }, error ? 8500 : 2800);
    this.render();
  }

  ask(title, message, choices, extra = {}) {
    if (!this.host.isConnected || this.dialog) cancel();
    return new Promise(resolve => {
      this.dialog = { title, message, choices, ...extra, answer: value => {
        this.dialog = null;
        this.render();
        resolve(value);
      } };
      this.render();
    });
  }

  showImage(image) {
    this.ask('查看图片', '', [], { image });
  }

  pendingChanges() {
    if (this.busy || this.dialog) return { pending: true, message: '请先完成当前文档操作。' };
    for (const doc of this.tabs) {
      doc.editor?.flush();
      if (doc.staged !== doc.version && !doc.draftError) {
        this.stage(doc);
        return { pending: true, message: '正在保存本机草稿，请稍后再切换。' };
      }
      if (doc.draftError && doc.dirty) return true;
    }
    return false;
  }

  destroy() {
    clearTimeout(this.hideNotice);
    this.dialog?.answer(null);
    for (const doc of this.tabs) {
      clearTimeout(doc.timer);
      if (doc.staged !== doc.version && !doc.saving) this.stage(doc);
    }
  }

  change(doc, text) {
    if (doc.text === text || !this.tabs.includes(doc)) return;
    doc.text = text;
    doc.dirty = doc.clean !== text;
    doc.version++;
    doc.draftError = '';
    doc.saved = false;
    clearTimeout(doc.timer);
    doc.lastStaged ??= Date.now();
    doc.timer = setTimeout(() => this.stage(doc), Math.min(draftDelay, Math.max(0, doc.lastStaged + 5000 - Date.now())));
    this.render();
  }

  async stage(doc) {
    if (doc.saving || !this.tabs.includes(doc)) return;
    try { await flushDraft(doc); }
    catch (error) {
      doc.draftError = error.message;
      this.notify('草稿保存失败，请手动保存文件。' + error.message, true);
    }
    this.render();
  }

  activate(doc) {
    const previous = this.active;
    if (previous && previous !== doc && this.tabs.includes(previous)) {
      previous.editor?.flush();
      if (previous.staged !== previous.version) this.stage(previous);
    }
    this.active = doc;
    this.find = null;
    this.render();
  }

  newTab(source) {
    const doc = documentState(source?.name || '未命名 ' + (++this.sequence) + '.md', source);
    if (source && this.tabs.length === 1 && this.active.untitled && !this.active.dirty) this.tabs.pop();
    doc.untitled = !source;
    this.tabs.push(doc);
    this.activate(doc);
    return doc;
  }

  mode(mode) {
    this.active.editor?.flush();
    this.find = null;
    this.active.mode = mode;
    this.render();
  }

  async recover(item, remove = false) {
    const saved = await drafts('get', item.id);
    if (saved) {
      if (remove) {
        if (!await this.ask('删除草稿？', saved.name, [['删除草稿', true]])) return;
        await drafts('delete', item.id, saved.token);
      } else {
        const existing = saved.handle && await this.findTab(saved.handle);
        if (existing) throw Error('请先关闭这个文件的当前标签。');
        this.newTab({ ...saved, clean: null, dirty: true, restored: true });
      }
    }
    this.recovery = this.recovery.filter(row => row !== item);
    this.render();
  }

  async close(doc) {
    if (doc.saving) return;
    doc.editor?.flush();
    if (doc.dirty) {
      const choice = await this.ask('保存文档修改？', doc.name, [['保存', 'save'], ['放弃', 'drop']]);
      if (!choice) return;
      if (choice === 'save' && (!await this.save(doc) || doc.dirty)) return;
    }
    clearTimeout(doc.timer);
    if (doc.token || doc.queue) await flushDraft(doc, true);
    const index = this.tabs.indexOf(doc);
    this.tabs.splice(index, 1);
    if (!this.tabs.length) this.newTab();
    else if (doc === this.active) this.activate(this.tabs[Math.min(this.tabs.length - 1, index)]);
    else this.render();
  }

  async findTab(handle) {
    for (const doc of this.tabs) if (doc.handle && await files.same(handle, doc.handle)) return doc;
  }

  async remember(doc) {
    if (!doc.handle || temporary) return;
    const { handle, directory, root, name } = doc;
    let id = newId();
    for (const recent of this.recent) {
      if (await files.same(handle, recent.handle)) { id = recent.id; break; }
    }
    this.recent = await recentFiles({ id, handle, directory, root, name });
    this.render();
  }

  async openFile({ handle, file, directory, root }) {
    if (handle) {
      const existing = await this.findTab(handle);
      if (existing) {
        if (directory) Object.assign(existing, { directory, root });
        return this.activate(existing);
      }
      file = await files.read(handle);
    }
    const content = await readDocument(file);
    const doc = this.newTab({ name: file.name, handle, directory, root, ...content, saved: true });
    this.run(() => this.remember(doc));
  }

  async open() {
    if (!host.getInfo().open) return this.input.click();
    const handles = await files.open(true);
    for (const handle of handles) await this.openFile({ handle });
  }

  async openDirectory() {
    const handle = await folders.choose();
    this.folder = handle;
    this.render();
  }

  filesEvent(event, doc) {
    const transfer = event.clipboardData || event.dataTransfer;
    if (!transfer?.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    const files = Array.from(transfer.files);
    this.run(async () => {
      const images = files.filter(file => imageType.test(file.type));
      if (images.length) await this.addImages(doc, images);
      for (const file of files.filter(file => !images.includes(file))) await this.openFile({ file });
    });
  }

  async addImages(doc, files) {
    return this.run(async () => {
      const images = { ...doc.images };
      const lines = [];
      for (const file of files) {
        const type = imageType.exec(file.type)?.[1];
        if (!type) throw Error('支持 PNG、JPEG、GIF 和 WebP 图片。');
        const path = 'assets/image-' + newId() + '.' + type;
        images[path] = await dataURL(file);
        lines.push('![图片](./' + path + ')');
      }
      if (this.tabs.includes(doc) && lines.length) {
        doc.images = images;
        doc.editor.insert(lines.join('\n'));
      }
    });
  }

  async directoryFor(handle, root) {
    if (!root || !handle) return;
    return folders.parent(root, handle);
  }

  async prepareImages(doc, target, text) {
    const images = Object.fromEntries(Object.entries(doc.images).filter(([path]) => text.includes(path)));
    if (!Object.keys(images).length) return text;
    if (!target.directory) {
      const choices = [['嵌入图片', 'embed']];
      if (target.handle && host.getInfo().directory) choices.unshift(['选择目录', 'folder']);
      const choice = await this.ask('保存文档图片', '选择包含文档的文件夹以使用 assets 相对路径，或将图片嵌入 Markdown。', choices);
      if (!choice) cancel();
      if (choice === 'embed') {
        for (const [path, url] of Object.entries(images)) text = text.replaceAll('./' + path, url).replaceAll(path, url);
        return text;
      }
      target.root = await folders.choose(target.handle);
      target.directory = await this.directoryFor(target.handle, target.root);
      if (!target.directory) throw Error('所选文件夹未包含目标文件，图片仍保存在草稿中。');
    }
    await folders.writeAsset(target.directory, images);
    return text;
  }

  async save(doc, as = false) {
    if (doc.saving) return false;
    doc.editor?.flush();
    if (!as && !doc.dirty && doc.handle) return true;
    doc.saving = true;
    this.busy++;
    this.render();
    try {
      const version = doc.version;
      const source = doc.text;
      let handle = doc.handle;
      let expected = doc.baseline;
      if (!as && !handle && doc.restored && expected && host.getInfo().open) {
        const choice = await this.ask('重新关联原文件', '请重新选择 ' + doc.name + ' 以核对磁盘版本，或另存为新文件。',
          [['选择原文件', 'original'], ['另存为', 'copy']]);
        if (!choice) return false;
        if (choice === 'original') {
          [handle] = await files.open();
          if (handle.name !== doc.name || await this.findTab(handle)) throw Error('请选择同名且未在其他标签中打开的文件。');
        }
      }
      let same = !as && !!handle;
      if (same) {
        const disk = await readDocument(await files.read(handle));
        if (disk.baseline !== expected) {
          const choice = await this.ask('磁盘文件已更改', '请核对两个版本，再选择保存方式。',
            [['另存为', 'saveAs'], ['加载磁盘版本', 'reload'], ['覆盖磁盘版本', 'overwrite']],
            { diff: [disk.text, source] });
          if (!choice) return false;
          if (choice === 'reload') {
            if (version !== doc.version) throw Error('编辑内容已改变，请重新核对。');
            Object.assign(doc, disk, { handle, dirty: false, restored: false, images: {}, saved: true, revision: (doc.revision || 0) + 1 });
            await flushDraft(doc, true);
            return true;
          }
          same = choice !== 'saveAs';
          expected = disk.baseline;
        }
      }
      if (!same) {
        if (!host.getInfo().save) {
          const text = await this.prepareImages(doc, {}, source);
          await download(doc.name, encode({ ...doc, text }));
          this.notify('已请求下载副本，请核对下载结果。');
          return false;
        }
        handle = await files.saveAs(doc.name, doc.handle || this.folder);
        if (!markdownName(handle.name)) throw Error('请使用 .md 或 .markdown 文件名。');
        const opened = await this.findTab(handle);
        if (opened && opened !== doc) throw Error('该文件已在其他标签打开。');
        const disk = await readDocument(await files.read(handle));
        expected = disk.baseline;
        if (opened === doc && doc.baseline !== expected) throw Error('原文件已变更，请重新核对后保存。');
      }
      const root = same && doc.root ? doc.root : this.folder;
      const directory = same && doc.directory ? doc.directory : await this.directoryFor(handle, root);
      const target = { handle, root, directory };
      const text = await this.prepareImages(doc, target, source);
      const bytes = !doc.dirty && doc.bytes ? doc.bytes : encode({ ...doc, text });
      const baseline = await files.save(handle, expected, bytes);
      Object.assign(doc, target, { name: handle.name, untitled: false, restored: false, baseline, bytes, clean: text });
      if (doc.version === version && text !== source) {
        doc.text = text;
        doc.revision = (doc.revision || 0) + 1;
      }
      if (doc.version === version) doc.images = {};
      doc.dirty = doc.text !== text;
      doc.saved = !doc.dirty;
      this.run(() => this.remember(doc));
      await flushDraft(doc);
      return true;
    } finally {
      doc.saving = false;
      this.busy--;
      if (doc.staged !== doc.version) this.stage(doc);
      this.render();
    }
  }

  async copy(text) {
    await clipboard.write(text);
    this.notify('已复制');
  }

  async export(action) {
    const doc = this.active;
    doc.editor?.flush();
    if (action === 'source') return this.copy(doc.text);
    if (action === 'markdown') {
      const text = await this.prepareImages(doc, {}, doc.text);
      await download(doc.name, !doc.dirty && doc.bytes || encode({ ...doc, text }));
      return;
    }
    this.busy++;
    try {
      const output = exportView({ ...doc }, action);
      if (action === 'rich') {
        await clipboard.write(doc.text, await output);
        this.notify('已复制富文本');
      } else await output;
    } finally { this.busy--; }
  }

  shortcut(event) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      if (this.dialog) return;
      if (this.find) this.find = null;
      else this.focus = false;
      this.render();
      return;
    }
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || this.dialog) return;
    const action = {
      n: () => this.newTab(), o: () => this.open(), s: () => this.save(this.active, event.shiftKey),
      f: () => this.search(false), h: () => this.search(true), p: () => this.export('print'),
    }[event.key.toLowerCase()];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    this.run(action);
  }

  search(replace) {
    this.mode('raw');
    this.find = { replace };
    this.render();
    requestAnimationFrame(() => this.host.querySelector('[aria-label="查找内容"]')?.focus());
  }
}
