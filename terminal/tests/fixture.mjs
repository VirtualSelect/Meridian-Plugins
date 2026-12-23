import ssh from 'ssh2';
import { once } from 'node:events';
import { generateKeyPairSync, randomUUID } from 'node:crypto';

const { Server, utils } = ssh;

// Entirely in memory. The shell echoes data, it never spawns a command.
export async function fixture() {
  const entries = new Map();
  const password = randomUUID();
  const clients = new Set();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const identity = { private: privateKey.export({ type: 'sec1', format: 'pem', cipher: 'aes-256-cbc', passphrase: password }) };
  const publicKey = utils.parseKey(identity.private, password);
  const host = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const server = new Server({ hostKeys: [host] }, (client) => {
    clients.add(client);
    client.on('error', () => {}).on('close', () => clients.delete(client));
    client.on('authentication', (auth) => {
      if (
        auth.username === 'fixture' &&
        ((auth.method === 'password' && auth.password === password) ||
          (auth.method === 'publickey' &&
            auth.key.data.equals(publicKey.getPublicSSH()) &&
            (!auth.signature || publicKey.verify(auth.blob, auth.signature))))
      )
        auth.accept();
      else auth.reject();
    });
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (yes) => yes?.());
        session.on('window-change', (yes) => yes?.());
        session.on('shell', (yes) => {
          const stream = yes();
          stream.on('error', () => {});
          stream.write('\x1b[32m本机测试\x1b[0m\r\n');
          stream.on('data', (bytes) => stream.write(bytes));
          stream.on('end', () => stream.end());
        });
        session.on('sftp', (yes) => {
          const fs = yes();
          const ok = (id) => fs.status(id, 0);
          const missing = (id) => fs.status(id, 2);
          const attrs = (file) => ({ mode: 0o100600, atime: 1, mtime: 1, size: entries.get(file)?.length || 0 });
          const attr = (id, file) => (entries.has(file) ? fs.attrs(id, attrs(file)) : missing(id));
          fs.on('REALPATH', (id) => fs.name(id, [{ filename: '/', longname: '/', attrs: {} }]));
          fs.on('LSTAT', attr).on('STAT', attr);
          fs.on('FSTAT', (id, handle) => attr(id, handle.toString()));
          fs.on('OPENDIR', (id) => fs.handle(id, Buffer.from('dir')));
          let list = false;
          fs.on('READDIR', (id) => {
            if (list || !entries.size) {
              list = false;
              return fs.status(id, 1);
            }
            list = true;
            fs.name(
              id,
              [...entries].map(([path]) => ({ filename: path.slice(1), longname: path, attrs: attrs(path) }))
            );
          });
          fs.on('OPEN', (id, file, flags) => {
            if (flags & 2) entries.set(file, Buffer.alloc(0));
            if (!entries.has(file)) return missing(id);
            fs.handle(id, Buffer.from(file));
          });
          fs.on('WRITE', (id, handle, offset, bytes) => {
            const file = handle.toString();
            const previous = entries.get(file);
            const next = Buffer.alloc(Math.max(previous.length, offset + bytes.length));
            previous.copy(next);
            bytes.copy(next, offset);
            entries.set(file, next);
            ok(id);
          });
          fs.on('READ', (id, handle, offset, length) => {
            const bytes = entries.get(handle.toString());
            if (offset >= bytes.length) return fs.status(id, 1);
            fs.data(id, bytes.subarray(offset, offset + length));
          });
          fs.on('RENAME', (id, from, to) => {
            if (entries.has(to)) return fs.status(id, 4);
            entries.set(to, entries.get(from));
            entries.delete(from);
            ok(id);
          });
          fs.on('REMOVE', (id, file) => {
            entries.delete(file);
            ok(id);
          });
          fs.on('CLOSE', ok);
        });
      })
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    entries,
    identity,
    config: {
      host: '127.0.0.1',
      port: server.address().port,
      username: 'fixture',
      password,
      keepalive: 30,
      timeout: 8,
    },
    close() {
      for (const client of clients) client.end();
      server.close();
    },
  };
}
