import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { promisify } from 'node:util';

function path(value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.length > 4096) throw Error('路径无效。');
  return value;
}
function child(directory, name) {
  if (path(name).includes('/') || name === '.' || name === '..') throw Error('请填写单个文件名。');
  return posix.join(directory, name);
}
function call(client, method, ...args) {
  return promisify(client[method]).call(client, ...args);
}
async function exists(client, file) {
  try {
    await call(client, 'lstat', file);
    return true;
  } catch (error) {
    if (error.code === 2) return false;
    throw error;
  }
}
function attributes({ filename, attrs }) {
  return {
    name: filename,
    directory: attrs.isDirectory(),
    link: attrs.isSymbolicLink(),
    mode: (attrs.mode & 0o7777).toString(8).padStart(4, '0'),
    size: attrs.size,
    modified: attrs.mtime * 1000,
  };
}

export function fileManager(client, report) {
  const transfers = new Map();
  let channel;
  async function sftp() {
    if (!channel) {
      channel = call(client, 'sftp')
        .then((stream) => {
          stream.on('error', () => stream.destroy());
          stream.once('close', () => {
            channel = null;
          });
          return stream;
        })
        .catch((error) => {
          channel = null;
          throw error;
        });
    }
    return channel;
  }
  async function cancel(id) {
    const job = transfers.get(id);
    if (!job) return;
    job.controller.abort();
    if (job.cancel) await job.cancel();
  }
  async function command(body, response) {
    const { action, transfer } = body;
    if (action === 'cancelTransfer') return cancel(transfer);
    const job = transfers.get(transfer);
    if (action === 'uploadPart' || action === 'finishUpload') {
      if (!job?.write || job.controller.signal.aborted) throw Error('上传已取消。');
      return action === 'uploadPart' ? job.write(body.chunk) : job.finish();
    }
    const fs = await sftp();
    const location = path(body.path);
    if (action === 'listFiles') {
      const dir = await call(fs, 'realpath', location);
      const files = await call(fs, 'readdir', dir);
      return { path: dir, files: files.filter((f) => !['.', '..'].includes(f.filename)).map(attributes) };
    }
    const file = child(location, body.name);
    switch (action) {
      case 'mkdir':
        return call(fs, 'mkdir', file);
      case 'rename':
        if (await exists(fs, child(location, body.next))) throw Error('目标已存在。');
        return call(fs, 'rename', file, child(location, body.next));
      case 'delete':
        if (!body.confirmed) throw Error('请确认删除。');
        return call(fs, body.directory ? 'rmdir' : 'unlink', file);
      case 'exists':
        return exists(fs, file);
      case 'upload':
      case 'download':
        break;
      default:
        throw Error('无效的文件操作。');
    }
    if (job || !transfer || transfers.size >= 2) throw Error('传输队列已满。');
    const controller = new AbortController();
    const signal = controller.signal;
    const task = { controller };
    transfers.set(transfer, task);
    let received = 0,
      last = 0;
    function update(count) {
      received += count;
      if (Date.now() - last >= 100 || received === body.size) {
        report({ transfer, received });
        last = Date.now();
      }
    }
    if (action === 'download') {
      // Writable streams also emit close after a successful finish.
      const abort = () => {
        if (!response.writableFinished) controller.abort();
      };
      try {
        response.once('close', abort);
        const source = fs.createReadStream(file);
        const progress = new Transform({
          transform(data, _, done) {
            if (received + data.length > body.size) return done(Error('文件大小已变化，请刷新目录。'));
            update(data.length);
            done(null, data);
          },
          flush(done) {
            done(received === body.size ? null : Error('文件大小已变化，请刷新目录。'));
          },
        });
        response.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': body.size,
          'Content-Disposition': 'attachment',
        });
        await pipeline(source, progress, response, { signal });
      } finally {
        response.off('close', abort);
        transfers.delete(transfer);
      }
      return;
    }
    const temp = child(location, '.meridian-' + randomUUID() + '.part');
    let handle;
    try {
      if (!body.overwrite && (await exists(fs, file))) throw Error('目标已存在，请选择覆盖或重命名。');
      handle = await call(fs, 'open', temp, 'wx', 0o600);
      task.cancel = async () => {
        if (!transfers.delete(transfer)) return;
        if (handle) await call(fs, 'close', handle).catch(() => {});
        await call(fs, 'unlink', temp).catch(() => {});
      };
      signal.throwIfAborted();
      task.write = async (bytes) => {
        if (!Buffer.isBuffer(bytes) || received + bytes.length > body.size) throw Error('上传文件长度不符。');
        await call(fs, 'write', handle, bytes, 0, bytes.length, received);
        update(bytes.length);
      };
      task.finish = async () => {
        if (received !== body.size) throw Error('上传中断。');
        await call(fs, 'close', handle);
        handle = null;
        signal.throwIfAborted();
        if (body.overwrite && (await exists(fs, file))) await call(fs, 'ext_openssh_rename', temp, file);
        else await call(fs, 'rename', temp, file);
        transfers.delete(transfer);
      };
    } catch (error) {
      await task.cancel?.();
      transfers.delete(transfer);
      throw error;
    }
  }
  return {
    async command(body, response) {
      try {
        return await command(body, response);
      } catch (error) {
        if (error.code === 3) throw Error('远端拒绝访问该文件。');
        if (error.code === 2) throw Error('远程文件或目录不存在。');
        if (error.name === 'AbortError') throw Error('传输已取消。');
        if (/[\u4e00-\u9fff]/.test(error.message)) throw error;
        throw Error('文件操作失败，请检查路径、权限、磁盘空间和 SFTP 支持。');
      }
    },
    close: () => Promise.allSettled([...transfers.keys()].map(cancel)),
  };
}
