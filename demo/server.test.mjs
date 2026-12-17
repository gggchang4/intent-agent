import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createDemoServer } from './server.mjs';
import { forecast } from './engine.mjs';
import { toAgent2 } from './agent2.mjs';
import { primaryCases } from './cases.mjs';

async function start(t, predict = () => ({ok:true})) {
  const run = t.mock.fn(predict);
  const server = createDemoServer(run);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    return closed;
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const headers = {origin,'content-type':'application/json; charset=utf-8'};
  const post = (body, extra) => fetch(origin + '/api/predict', {
    method:'POST', headers:{...headers,...extra}, body
  });
  return {server,origin,headers,post,run};
}

// 直接控制 Host 和请求体的送达时机。
function stream(origin, headers) {
  const req = request(origin + '/api/predict', {method:'POST', headers, agent:false});
  const status = once(req, 'response').then(([res]) => {
    res.resume();
    return res.statusCode;
  });
  return {req,status};
}

test('静态页面和存档路由可读，报告禁止脚本，未知路径不映射到磁盘',async t => {
  const {origin,run} = await start(t);
  const groups = [
    ['text/html',['/','/feedback','/hierarchy','/evaluation','/joint','/joint.html','/next.html']],
    ['text/css',['/style.css']], ['text/javascript',['/app.js']],
    ['application/json',['/api/usb','/api/live','/api/report','/api/holdout','/api/first']]
  ];
  for (const [mime,paths] of groups) {
    for (const path of paths) {
      const res = await fetch(origin + path + '?test=1');
      assert.equal(res.status,200,path);
      assert.equal(res.headers.get('content-type'),mime+'; charset=utf-8');
      assert.equal(res.headers.get('cache-control'),'no-store');
      assert.equal(res.headers.get('x-content-type-options'),'nosniff');
      const report = mime==='text/html' && path!=='/';
      assert.match(res.headers.get('content-security-policy'), report ? /default-src 'none'/ : /default-src 'self'/);
      if (mime==='application/json') assert.ok((await res.json()).cases.length);
      else assert.ok((await res.text()).length);
    }
  }
  for (const path of ['/server.mjs','/api/predict','/api/unknown'])
    assert.equal((await fetch(origin+path)).status,404);
  assert.equal(run.mock.callCount(),0);
});

test('切换示例经本地预判返回历史证据，不调用完整模型',async t=>{
  const {origin,headers,run}=await start(t);
  const sample=await fetch(origin+'/api/transition-example');
  assert.equal(sample.status,200);
  const response=await fetch(origin+'/api/forecast',{method:'POST',headers,body:await sample.text()});
  const result=await response.json();
  assert.equal(response.status,200);
  assert.equal(result.engine_version,7);
  const f=result.foreground_forecast;
  assert.equal(f.transition_evidence.support,3);
  assert.equal(f.transition_evidence.comparison_support,0);
  assert.notEqual(f.destinations[0].app_id,f.transition_evidence.prior_app_id);
  assert.equal(run.mock.callCount(),0);
});

test('只有 include=agent2 才在原响应上附加最终快照的投影，不增加推理次数', async t => {
  const archive = JSON.parse(await readFile(new URL('./results/report-v7.json', import.meta.url), 'utf8'));
  const {frames, memory, output, latency_ms, model, tokens, error, engine_version} =
    archive.cases.find(row => row.id === 'group-share');
  const full = {output, latency_ms, model, tokens, error, engine_version};
  const quick = forecast(frames);
  const {origin, headers, run} = await start(t, () => structuredClone(full));
  const body = JSON.stringify({frames, memory});
  for (const [route, original, packet] of [['forecast', quick, quick], ['predict', full, output]]) {
    for (const query of ['', '?include=other', '?include=agent2']) {
      const before = run.mock.callCount();
      const res = await fetch(origin + '/api/' + route + query, {method:'POST', headers, body});
      assert.equal(res.status, 200);
      const expected = query === '?include=agent2' ? {...original, agent2:toAgent2(packet)} : original;
      assert.deepStrictEqual(await res.json(), JSON.parse(JSON.stringify(expected)));
      assert.equal(run.mock.callCount() - before, route === 'predict' ? 1 : 0);
    }
  }
});

test('预测要求本机 Host、同源及 JSON 类型，只向引擎传入轨迹、记忆和上界',async t => {
  const result={output:{summary:'本地回放'},engine_version:5};
  const {origin,headers,post,run} = await start(t,()=>result);
  const frames=[{seq:1}], memory=[{id:'m'}], asOf='2026-12-16T00:00:00Z';
  const input = JSON.stringify({frames,memory,asOf,gold:{},actual:{}});
  const invalidHost = stream(origin,{...headers,host:'other.invalid'});
  invalidHost.req.end(input);
  assert.equal(await invalidHost.status,403);
  const missing = stream(origin,{'content-type':'application/json'});
  missing.req.end(input);
  assert.equal(await missing.status,403);
  assert.equal((await post(input,{origin:'http://other.invalid'})).status,403);
  assert.equal((await post(input,{'content-type':'application/jsonp'})).status,403);
  assert.equal((await post(input,{'content-type':'text/plain'})).status,403);
  assert.equal(run.mock.callCount(),0);
  const res=await post(input);
  assert.equal(res.status,200);
  assert.deepEqual(await res.json(),result);
  assert.deepEqual(run.mock.calls[0].arguments,[frames,memory,undefined,{asOf}]);
  assert.equal((await post(JSON.stringify({frames}))).status,200);
  assert.deepEqual(run.mock.calls[1].arguments,[frames,[],undefined,{asOf:undefined}]);
});

test('按 UTF-8 字节数限制固定长度和分块请求，超限仍返回 413',async t => {
  const {origin,headers,post,run} = await start(t);
  const body = JSON.stringify({frames:[{text:'中文'}]});
  const exact = body + ' '.repeat(64_000-Buffer.byteLength(body));
  assert.equal((await post(exact)).status,200);
  assert.equal((await post(exact+' ')).status,413);
  const chunked=stream(origin,headers);
  chunked.req.write(exact);
  chunked.req.end(' ');
  assert.equal(await chunked.status,413);
  assert.equal(run.mock.callCount(),1);
});

test('上传不占推理名额，并发请求不会释放正在进行的推理',async t => {
  const started=Promise.withResolvers(), pending=Promise.withResolvers();
  const {server,origin,headers,post,run} = await start(t,()=>{
    started.resolve();
    return pending.promise;
  });
  const incoming=once(server,'request');
  const slow=stream(origin,headers);
  slow.req.write('{"frames":');
  await incoming;
  const active=post('{"frames":[]}');
  try {
    const entered = await Promise.race([started.promise.then(()=>true),active.then(()=>false)]);
    assert.ok(entered,'推理不应被未完成的上传阻塞');
    slow.req.end('[]}');
    assert.equal(await slow.status,429);
    assert.equal((await post('{"frames":[]}')).status,429);
    const response=await fetch(origin+'/api/forecast',{method:'POST',headers,
      body:JSON.stringify({frames:primaryCases[0].frames})});
    assert.equal(response.status,200);
    const packet=await response.json();
    assert.equal(packet.foreground_forecast.current_app_id,'app_map');
    assert.equal(packet.task_context.from_app_id,'app_chat');
    assert.equal(packet.observed.seq,42);
    assert.equal((await post('{"frames":[]}')).status,429);
    assert.equal(run.mock.callCount(),1);
  } finally {
    pending.resolve({ok:true});
  }
  assert.equal((await active).status,200);
  assert.equal((await post('{"frames":[]}')).status,200);
});

test('无效 JSON、超时、网络错误或校验失败均返回约定消息，随后可继续推理',async t => {
  const failures=[new DOMException('timeout','TimeoutError'),new TypeError('network'),Error('检查会话')];
  const {post,run}=await start(t,async()=>{
    if (failures.length) throw failures.shift();
    return {ok:true};
  });
  const messages=['输入不是有效 JSON','模型响应超时，请重试','模型连接失败或输入格式不完整，请检查','检查会话'];
  for (const [i,error] of messages.entries()) {
    const res=await post(i===0?'{':'{"frames":[]}');
    assert.equal(res.status,400);
    assert.deepEqual(await res.json(),{error});
  }
  assert.equal(run.mock.callCount(),3);
  assert.equal((await post('{"frames":[]}')).status,200);
});
