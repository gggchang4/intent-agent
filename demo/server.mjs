import { createServer } from 'node:http';
import { engineVersion, predict, forecast, createPredictionSession, coreText } from './engine.mjs';
import { toAgent2 } from './agent2.mjs';
import { recordKey } from './shared/identity.mjs';
import { availablePrefix, isNewer } from './observation/normalize.mjs';
import { outputVersion } from './delivery/snapshot.mjs';
import { requestOptions } from './runtime/options.mjs';

const host = '127.0.0.1';
const inputBytes = 64_000;
const historyBytes = 4 * 1024 * 1024;
const maxBytes = inputBytes + historyBytes;
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

async function readBody(req) {
  if (Number(req.headers['content-length']) > maxBytes) return null;
  const chunks = [];
  let size = 0;
  // 分块上传超限时保留连接，先让客户端收到 413。
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('请求应为包含 frames 的对象');
  // Only compact history arrays get a separate budget. Large traces and
  // whitespace still count towards the original 64,000-byte request limit.
  if (size > inputBytes) {
    const history = [body.foregroundHistory, body.memory]
      .filter(Array.isArray)
      .reduce((bytes, rows) => bytes + Buffer.byteLength(JSON.stringify(rows)), 0);
    if (history > historyBytes || size - history > inputBytes) return null;
  }
  return body;
}

function errorMessage(error) {
  if (error instanceof SyntaxError) return '输入不是有效 JSON';
  if (error?.name === 'TimeoutError') return '模型响应超时，请重试';
  if (error?.name === 'TypeError') return '模型连接失败或输入格式不完整，请检查';
  return error?.message || '推理失败，请重试';
}

// Transfer one in-flight provider request to an equivalent refresh. A change
// anywhere in the normalized prefix or prediction options forces a fresh call.
// Work cannot outlive the original deadline, even through many refreshes.
function pendingCall(job, prior, scope) {
  return ({ prefix, state }, invoke, until) => {
    const key = frames => recordKey(scope, frames);
    const work = state.unchanged && prior?.work;
    const reuse = work && !work.abort.signal.aborted && work.until > performance.now() &&
      work.key === key(prefix.slice(0, -1));
    const current = job.work = reuse ? work : { abort: new AbortController(), until };
    current.key = key(prefix);
    current.until = Math.min(current.until, until);
    return {
      until: current.until,
      call(payload, features, signal) {
        current.owner = signal;
        signal.addEventListener('abort', () => {
          if (current.owner === signal) current.abort.abort(signal.reason);
        }, { once: true });
        current.result ??= invoke(payload, features, current.abort.signal);
        return current.result.finally(() => { if (job.work === current) job.work = null; });
      }
    };
  };
}

// Proxies forward properties even when they defer invocation. Only the native
// predictor is managed by default. Wrappers must opt in to synchronous registration.
export function createAgent1Server(runPrediction = predict, { managed = runPrediction === predict } = {}) {
  let busy = null;
  const sessionState = managed && createPredictionSession();
  return createServer(async (req, res) => {
    const path = req.url.split('?', 1)[0];
    const authority = host + ':' + req.socket.localPort;
    const origin = 'http://' + authority;
    function send(status, body) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) {
        res.end(JSON.stringify({ stage: 'error', ...body }) + '\n');
        return;
      }
      res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    }

    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== origin))
      return send(403, { error: '仅限本机同源请求' });
    const local = path === '/api/forecast';
    if (req.method !== 'POST' || (!local && path !== '/api/predict')) return send(404, { error: '未找到接口' });
    const mime = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (req.headers.origin !== origin || mime !== 'application/json')
      return send(403, { error: '请使用同源 Origin 和 application/json' });

    const rejectBusy = () => send(429, { error: '已有推理请求，请稍后再试' });
    if (!local && busy && !managed) return rejectBusy();
    try {
      const body = await readBody(req);
      if (body === null) {
        req.resume();
        return send(413, { error: '请求超限，轨迹与配置最多 64000 字节，历史和记忆另限 4 MiB' });
      }
      const options = requestOptions(body, local);
      const query = new URLSearchParams(req.url.slice(path.length));
      // Project Agent 2 only on delivery. Neither client-supplied context nor
      // the result of an earlier stage is input to the prediction or memory.
      const deliver = (packet, response = packet) => {
        if (packet?.schema_version !== outputVersion || packet.engine_version !== engineVersion ||
            !packet.scene || !packet.intent || !packet.next_app)
          throw Error('需要有效的 Agent 1 三项预测快照');
        if (query.has('view', 'core')) {
          const text = coreText(packet);
          if (response === packet) response = text;
          else response = { ...(response.stage && { stage: response.stage }), output: text,
            ...(response.error && { error: response.error }) };
        }
        return query.has('include', 'agent2') ? { ...response, agent2: toAgent2(packet) } : response;
      };
      if (local) {
        if (managed) options.sessionState = sessionState;
        return send(200, deliver(forecast(body.frames, options)));
      }
      if (res.destroyed) return;
      // Managed predictors guarantee synchronous forecast validation and cancellation.
      // Coalesce identical work; a newer revision may supersede the same account's session.
      const key = managed && recordKey(body.frames, body.memory, options);
      let job = busy;
      const stream = query.has('stream', '1');
      const early = output => {
        const first = deliver(output, { stage: 'forecast', output });
        res.writeHead(200, { ...headers, 'content-type': 'application/x-ndjson; charset=utf-8' });
        res.write(JSON.stringify(first) + '\n');
      };
      if (!job || !managed || job.key !== key || job.abort.signal.aborted) {
        const last = managed && availablePrefix(body.frames, options.asOf)?.at(-1);
        if (job && (!last || !isNewer(last, job.last) || last.context?.user_ref !== job.last.context.user_ref))
          return rejectBusy();
        const previous = job;
        job = { key, last, abort: new AbortController(), clients: 0 };
        if (managed) options.pending = pendingCall(job, previous, recordKey(body.memory, { ...options, asOf: undefined }));
        if (managed) options.sessionState = sessionState;
        options.signal = job.abort.signal;
        if (managed) options.onForecast = packet => {
          if (job.abort.signal.aborted) return;
          job.first = packet;
          busy = job;
        };
        else if (stream) options.onForecast = early;
        job.result = runPrediction(body.frames, body.memory ?? [], undefined, options);
        // Only a synchronous forecast can claim the slot. Cancel deferred
        // wrappers before they can enter a turn or dispatch a provider call.
        if (!managed) busy = job;
        else if (busy === job) previous?.abort.abort();
        else job.abort.abort();
      }
      job.clients++;
      let connected = true;
      const disconnect = () => {
        if (!connected) return;
        connected = false;
        if (--job.clients === 0) {
          if (!res.writableEnded) job.abort.abort();
          if (job === busy) busy = null;
        }
      };
      res.once('close', disconnect);
      try {
        if (stream && job.first) early(job.first);
        const result = await job.result;
        if (res.destroyed) return;
        // Stale observations legitimately return without a forecast.
        if (managed && !job.first && result.error !== 'stale')
          return send(400, { error: '托管预测必须同步交付预判' });
        const full = deliver(result.output, result);
        if (stream && res.headersSent) return res.end(JSON.stringify({ ...full, stage: 'result' }) + '\n');
        return send(200, full);
      } finally {
        res.off('close', disconnect);
        disconnect();
      }
    } catch (error) {
      return send(400, { error: errorMessage(error) });
    }
  });
}

// Retain existing headless clients importing the original factory name.
export { createAgent1Server as createDemoServer };

if (import.meta.main) {
  const port = Number(process.env.AGENT1_PORT || 8766);
  const server = createAgent1Server();
  server.listen(port, host, () => console.log('Agent 1 API · http://' + host + ':' + server.address().port));
}
