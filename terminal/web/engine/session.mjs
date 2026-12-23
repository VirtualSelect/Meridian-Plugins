import ssh from 'ssh2';
import { createHash } from 'node:crypto';
import { fileManager } from '../sftp/files.mjs';

function connectionError(error) {
  if (error.level === 'client-authentication') return '身份验证失败，请检查用户名和凭据。';
  if (error.level === 'client-timeout' || error.code === 'ETIMEDOUT') return '连接超时，请检查网络或 VPN。';
  if (error.code === 'ENOTFOUND') return '无法解析服务器名称。';
  if (error.code === 'ECONNREFUSED') return '连接被拒绝，请核对地址和 SSH 端口。';
  return 'SSH 连接失败，请检查网络、服务器及认证方式。';
}

export async function createSession(config, verify, emit, closed, test, signal) {
  const client = new ssh.Client();
  const files = fileManager(client, emit);
  let channel,
    rejected = false,
    ended = false;
  async function close() {
    if (ended) return;
    ended = true;
    signal.removeEventListener('abort', abort);
    await files.close();
    channel?.end();
    client.end();
    closed();
  }
  const identity = {};
  if (config.privateKey) {
    identity.privateKey = Buffer.from(config.privateKey);
    identity.passphrase = config.passphrase || undefined;
  } else identity.password = config.password;
  signal.throwIfAborted();
  const abort = () => client.destroy();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await new Promise((resolve, reject) => {
      client.on('error', (error) => {
        reject(Error(rejected ? '主机指纹未确认。' : connectionError(error)));
        close();
      });
      client.once('close', () => {
        reject(Error('连接已断开。'));
        close();
      });
      client.once('ready', () => {
        if (test) return resolve();
        client.shell({ term: 'xterm-256color', cols: 100, rows: 30 }, (error, stream) => {
          if (error) return reject(Error('服务器拒绝打开终端。'));
          channel = stream;
          stream.once('close', close).on('error', close);
          stream.stderr.on('data', (data) => emit({ data }));
          stream.on('data', (data) => emit({ data }));
          resolve();
        });
      });
      try {
        client.connect({
          host: config.host,
          port: config.port,
          username: config.username,
          ...identity,
          readyTimeout: config.timeout * 1000,
          keepaliveInterval: config.keepalive * 1000,
          hostVerifier(key, done) {
            const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
            verify(fingerprint).then(
              (allowed) => {
                rejected = !allowed;
                if (!ended) done(allowed);
              },
              () => {
                rejected = true;
                if (!ended) done(false);
              }
            );
          },
        });
      } catch {
        reject(Error('私钥格式或密钥口令无效。'));
      }
    });
    if (test) {
      await close();
      return;
    }
    return {
      close,
      async command(body, response) {
        if (ended) throw Error('会话已关闭。');
        if (body.action === 'input') {
          await new Promise((resolve, reject) =>
            channel.write(body.data, (error) => (error ? reject(Error('终端已断开。')) : resolve()))
          );
        } else if (body.action === 'resize') {
          channel.setWindow(body.rows, body.cols, 0, 0);
        } else if (body.action === 'disconnect') await close();
        else return files.command(body, response);
      },
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    identity.privateKey?.fill(0);
  }
}
