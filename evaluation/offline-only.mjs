// Use with node --import ./evaluation/offline-only.mjs --test.
// Server tests use loopback. Any unmocked provider access must fail locally.
import { Socket } from 'node:net';
delete process.env.DEEPSEEK_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.AGENT1_PROJECT_KEY;
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options.host : args[1];
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw Error('Offline tests');
  return connect.apply(this, args);
};
