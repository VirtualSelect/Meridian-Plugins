import { createSession } from './session.mjs';

const sessions = new Map();
const questions = new Map();
const send = (event) => {
  if (process.connected) process.send(event);
};

async function dispatch({ id, body }) {
  const { action, session } = body;
  if (action === 'probe') return { healthy: true, protocol: 1 };
  if (action === 'connect' || action === 'test') {
    const verify = (fingerprint) =>
      new Promise((resolve) => {
        questions.set(id, resolve);
        send({ id, fingerprint });
      });
    let disconnected = false;
    const close = () => {
      disconnected = true;
      sessions.delete(session);
      send({ session, event: 'closed' });
    };
    try {
      const value = await createSession(
        body.config,
        verify,
        (event) => send({ session, ...event }),
        close,
        action === 'test'
      );
      if (value && !disconnected) sessions.set(session, value);
      else if (action !== 'test') throw Error('会话已关闭。');
    } finally {
      questions.delete(id);
    }
    return;
  }
  const current = sessions.get(session);
  if (!current) throw Error('会话已断开，请重新连接。');
  return current.command(body);
}

process.on('message', async (message) => {
  const { id, allow } = message;
  if (typeof allow === 'boolean') {
    questions.get(id)?.(allow);
    questions.delete(id);
    return;
  }
  try {
    send({ id, value: await dispatch(message) });
  } catch (error) {
    send({ id, error: error.message });
  }
});
process.once('disconnect', async () => {
  await Promise.allSettled([...sessions.values()].map((item) => item.close()));
  process.exit(0);
});
