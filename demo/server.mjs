import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { predict,forecast,engineVersion } from './engine.mjs';
import { toAgent2 } from './agent2.mjs';

const host = '127.0.0.1';
const maxBytes = 64_000;
const workbenchCsp = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";
const reportCsp = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const report = file => ({file, type:'text/html', csp:reportCsp});
const files = new Map([
  ['/', {file:'public/index.html', type:'text/html'}],
  ['/style.css', {file:'public/style.css', type:'text/css'}],
  ['/semantic-labels.mjs', {file:'public/semantic-labels.mjs', type:'text/javascript'}],
  ['/app.js', {file:'public/app.js', type:'text/javascript'}],
  ['/api/usb', {file:'../device/v2/replay.json'}],
  ['/api/live', {file:'../device/v2/live.json'}],
  ['/feedback', report('../device/feedback/report.html')],
  ['/hierarchy', report('../device/hierarchy/report.html')],
  ['/evaluation', report('../evaluation/report.html')],
  ['/joint', report('../evaluation/joint.html')],
  ['/joint.html', report('../evaluation/joint.html')],
  ['/next.html', report('../evaluation/next.html')],
  ['/api/report', {file:'results/report-v'+engineVersion+'.json', fallback:'results/report-v7.json'}],
  ['/api/holdout', {file:'results/holdout-v'+engineVersion+'.json', fallback:'results/holdout-v7.json'}],
  ['/api/transition-example', {file:'../doc/agent1-transition.example.json'}],
  ['/api/fusion-example', {file:'../doc/agent1-fusion.example.json'}],
  ['/api/dependency-example', {file:'../doc/agent1-dependency.example.json'}],
  ['/api/first', {file:'results/first-run.json'}]
]);

async function readAsset({file, fallback}) {
  try {
    return await readFile(new URL(file, import.meta.url));
  } catch (error) {
    if (!fallback || error.code !== 'ENOENT') throw error;
    return readFile(new URL(fallback, import.meta.url));
  }
}

async function readBody(req) {
  if (Number(req.headers['content-length']) > maxBytes) return null;
  const chunks = [];
  let size = 0;
  // 分块上传超限时保留连接，先让客户端收到 413。
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

function errorMessage(error) {
  if (error instanceof SyntaxError) return '输入不是有效 JSON';
  if (error?.name === 'TimeoutError') return '模型响应超时，请重试';
  if (error?.name === 'TypeError') return '模型连接失败或输入格式不完整，请检查';
  return error?.message || '推理失败，请重试';
}

export function createDemoServer(runPrediction = predict) {
  let busy = false;
  return createServer(async (req, res) => {
    const path = req.url.split('?', 1)[0];
    const asset = files.get(path);
    const authority = host + ':' + req.socket.localPort;
    const origin = 'http://' + authority;
    function send(status, body, type = 'application/json') {
      if (res.destroyed || res.writableEnded) return;
      const data = Buffer.isBuffer(body) ? body : JSON.stringify(body);
      res.writeHead(status, {
        'content-type':type + '; charset=utf-8', 'cache-control':'no-store',
        'x-content-type-options':'nosniff', 'content-security-policy':asset?.csp ?? workbenchCsp
      });
      res.end(data);
    }

    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== origin))
      return send(403, {error:'仅限本机工作台'});
    if (req.method === 'GET' && asset) {
      try {
        return send(200, await readAsset(asset), asset.type);
      } catch {
        return send(404, {error:'未找到本地报告或文件'});
      }
    }
    const local=path==='/api/forecast';
    if (req.method !== 'POST' || (!local && path !== '/api/predict'))
      return send(404, {error:'未找到接口'});
    const mime = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (req.headers.origin !== origin || mime !== 'application/json')
      return send(403, {error:'请通过本地工作台提交'});

    const rejectBusy = () => send(429, {error:'已有推理请求，请稍后再试'});
    if (!local && busy) return rejectBusy();
    try {
      const text = await readBody(req);
      if (text === null) {
        req.resume();
        return send(413, {error:'轨迹过长，请选择较短的交互片段'});
      }
      const body = JSON.parse(text);
      const options={asOf:body.asOf};
      if(body.foregroundHistory!==undefined)options.foregroundHistory=body.foregroundHistory;
      if(body.installedApps!==undefined)options.installedApps=body.installedApps;
      if(body.prefixOnly!==undefined)options.prefixOnly=body.prefixOnly;
      const includeAgent2 = new URLSearchParams(req.url.slice(path.length)).has('include', 'agent2');
      const respond = result => send(200, includeAgent2
        ? {...result, agent2:toAgent2(local ? result : result.output)}
        : result);
      if (local) return respond(forecast(body.frames, options));
      if ([false,'dependency','shadow','llm_final','grounded'].includes(body.semanticFusion))options.semanticFusion=body.semanticFusion;
      if(options.semanticFusion==='grounded')options.observation=body.observation;
      if(body.appProfiles!==undefined)options.appProfiles=body.appProfiles;
      // 上传期间不占推理名额，读完后重新检查，只有占用者能释放。
      if (busy) return rejectBusy();
      busy = true;
      try {
        const result = await runPrediction(body.frames, body.memory ?? [], undefined, options);
        return respond(result);
      } finally {
        busy = false;
      }
    } catch (error) {
      return send(400, {error:errorMessage(error)});
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.AGENT1_PORT || 8766);
  if (port === 8765 && process.env.AGENT1_REUSE_V1 === '1')
    throw Error('复用旧工作台时请为新服务指定其他端口');
  const server = createDemoServer();
  server.listen(port, host, () => console.log('Agent 1 · http://' + host + ':' + server.address().port));
}
