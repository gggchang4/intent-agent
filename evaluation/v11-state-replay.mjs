// Offline mechanism check. Parse only the frozen structured entrance and
// previously recorded requests. No labels, manual notes, browser or scorer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { createPredictionSession, predict, prepare } from '../demo/engine.mjs';
import { requestOptions } from '../demo/runtime/options.mjs';

const file = process.argv[2];
if (!file) throw Error('请指定冻结的 V11 五栏审核页路径');
const sha = x => createHash('sha256').update(x).digest('hex');
const page = readFileSync(file, 'utf8'), checksum = sha(page);
const { cases, checks } = JSON.parse(page.split('id="records">')[1].split('</script>', 1)[0]);
assert.equal(checks.code.head.slice(0,7), '307b448');
assert.equal(Object.keys(cases).length, 8);
const coffee = 'R-4D2E9A58', plant = 'R-06152442', switchApp = 'R-BB9CBB81';

// Fixtures are only returned AFTER serialization. These are hypothetical
// answers, including overclaims, to exercise acceptance and rejection.
function fixture(id, seq) {
  const empty = { task: null, stage: null, actions: [], intents: [], evidence: [] };
  const scene = (task, stage, evidence, goals) => ({
    ...empty, task, stage, task_support: 'supported', evidence,
    intents: goals.map(([action,object_type]) => ({
      action, object_type, evidence, support: 'supported', why: 'OFFLINE_RESPONSE_ONLY'
    }))
  });
  if (id === coffee && seq >= 4 && seq <= 8) {
    const stage = seq < 7 ? 'searching' : seq === 7 ? 'results' : 'details';
    const goals = [['browse','product']];
    if (seq === 4 || seq === 8) goals.push(['purchase','product']);
    const p = scene('product_browse',stage,seq === 8 ? [7,8] : [seq],goals);
    if (seq === 8) {
      for (const option of p.intents) option.support = 'inferred';
      p.scene_description = '用户点开了搜索结果，正在查看咖啡滤杯的商品信息。';
      p.intents[0].description = '用户可能想了解这款滤杯是否适合手冲。';
      p.intents[1].description = '用户也可能打算购买这款滤杯。';
    }
    return p;
  }
  if (id === plant && [5,6].includes(seq))
    return scene('settings_change','editing',[seq],[['adjust','settings']]);
  if (id === switchApp && seq <= 2)
    return scene('product_browse','results',[seq],[['browse','product']]);
  return empty;
}

let body, reply;
const stats = { traces: 0, inputs: 0, taps: 0, edits: 0, visibleAncestorLinks: 0,
  clickableAncestors: 0, namedWithClickableAncestor: 0, withoutRetainedAncestor: 0,
  identicalIsolatedRequests: 0, maxUserBytes: 0, interceptedCalls: 0, socketAttempts: 0 };
Socket.prototype.connect = () => { stats.socketAttempts++; throw Error('Network prohibited'); };
process.env.DEEPSEEK_API_KEY = 'local-placeholder';
process.env.DEEPSEEK_API_URL = '';
globalThis.fetch = async (_url, init) => {
  stats.interceptedCalls++;
  assert.equal(body, null);
  body = init.body;
  assert.doesNotMatch(body, /OFFLINE_RESPONSE_ONLY|FORBIDDEN_ANNOTATION/);
  return Response.json({ model: 'simulated-only', choices: [{ message: { content: JSON.stringify(reply) } }] });
};

const withoutNewFacts = x => JSON.parse(JSON.stringify(x, (k,v) =>
  ['local_activity','ancestor','repeat_of'].includes(k) ? undefined : v));
for (const [id, { C: frames, requests }] of Object.entries(cases)) {
  const sessionState = createPredictionSession();
  stats.traces++;
  for (const [index, frame] of frames.entries()) {
    const prefix = frames.slice(0, index + 1), seq = frame.seq;
    const input = { frames: prefix, asOf: frame.available_at, timeoutMs: 15000 };
    const original = requests.C[index];
    assert.equal(sha(JSON.stringify(input)),original.inputHash);
    assert.equal(sha(original.body),original.hash);
    const ctx = prepare(prefix);
    const options = requestOptions(input);
    body = null;
    reply = fixture(id, seq);
    const result = await predict(prefix, [], undefined, { ...options, sessionState });
    assert.equal(result.error, null);
    const first = body;
    const user = JSON.parse(body).messages[1].content;
    const payload = JSON.parse(user);
    const old = JSON.parse(JSON.parse(original.body).messages[1].content);
    // The archive predates the foreground display name. Verify that the only
    // additional catalog entry is the name on the current view.
    const { app_id, app } = frame.current_view;
    if (payload.context.apps && !Object.hasOwn(old.context.apps ?? {}, app_id)) {
      assert.equal(app_id, frame.context.foreground_app_id);
      assert.deepEqual(payload.context.apps, { ...old.context.apps, [app_id]: app });
      old.context.apps = payload.context.apps;
    }
    assert.deepEqual(withoutNewFacts(payload), old);
    assert.equal(payload.trajectory.length, prefix.length);
    const out = result.output, step = payload.trajectory.at(-1), fact = ctx.state.facts.get(seq);
    assert.deepEqual(payload.local_activity, ctx.state.activity);
    assert.deepEqual(fact.observation.delta, step.delta);
    assert.equal(out.schema_version, 3);
    assert.ok(!('events' in out.observed));
    assert.equal(out.observed.foreground_app_id, frame.context.foreground_app_id);
    assert.ok(out.next_app.description?.trim());
    assert.equal(out.scene.description, reply.scene_description ?? null);
    assert.equal(out.intent.description, reply.intents.map(r => r.description).filter(Boolean).join('\n') || null);
    assert.deepEqual(out.next_app.app_ids,
      ctx.foreground?.destinations.map(r => r.app_id) ?? []);
    assert.equal(out.next_app.candidate_count, ctx.foreground?.candidate_count ?? 0);
    assert.ok(!out.intent.candidates.some(r => r.support === 'supported'));
    if (frame.action?.type === 'tap') {
      stats.taps++;
      assert.deepEqual(fact.event.association,step.event.association);
      assert.equal(fact.hit, null);
    }
    if (frame.action?.type === 'edit') {
      stats.edits++;
      assert.equal(step.event.input,frame.action.region);
      assert.equal(fact.event.input,frame.action.region);
    }
    const nodes = new Map(frame.ui.nodes.map(row => [row[0],row[1]]));
    const included = new Map(payload.current_view.items.map(item => [item.node,item]));
    for (const row of payload.current_view.items) {
      let parent = nodes.get(row.node);
      if (included.has(parent) || parent == null) continue;
      while (nodes.has(parent) && !included.has(parent)) parent = nodes.get(parent);
      if (parent == null || !included.has(parent)) {
        assert.equal(row.ancestor, undefined);
        stats.withoutRetainedAncestor++;
      }
      else {
        assert.equal(row.ancestor,parent);
        stats.visibleAncestorLinks++;
        if (included.get(parent).can?.includes('tap')) {
          stats.clickableAncestors++;
          if (row.text || row.description) stats.namedWithClickableAncestor++;
        }
      }
    }
    stats.inputs++;
    stats.maxUserBytes = Math.max(stats.maxUserBytes, Buffer.byteLength(user));
    // Cold replay with forbidden extra annotations and an unavailable future.
    const dirty = structuredClone(prefix);
    for (const f of dirty) {
      f.goal = f.step_instructions = f.context.manual = f.current_view.review = 'FORBIDDEN_ANNOTATION';
      if (f.action) f.action.answer = 'FORBIDDEN_ANNOTATION';
    }
    const later = new Date(Date.parse(input.asOf) + 1000).toISOString();
    dirty.push({ ...frame, seq: seq + 1, event_at: later, available_at: later, ui: { manual: 'FORBIDDEN_ANNOTATION' } });
    body = null;
    const isolated = await predict(dirty, [], undefined, options);
    assert.equal(isolated.error,null);
    assert.equal(body, first);
    assert.equal(isolated.output.observation_id, out.observation_id);
    stats.identicalIsolatedRequests++;

    if (id === coffee && seq === 5)
      assert.ok(sessionState.inspect().hypotheses.some(r => r.reason === 'input_changed'));
    if (id === coffee && seq === 6) {
      assert.equal(out.scene.task_type,null);
      assert.equal(step.event.association.target.label.trim(),'手冲咖啡滤杯');
      assert.equal(step.event.after_link.reason,'unusable_after');
    }
    if (id === coffee && seq === 8) {
      assert.equal(ctx.state.progress.active,null);
      assert.deepEqual(out.next_app.app_ids,[]);
      assert.deepEqual(out.scene.evidence,[7,8]);
      assert.equal(out.intent.primary_rank,null);
      assert.equal(out.intent.candidates.length,2);
      assert.equal(out.next_app.status,'unknown_foreground');
      assert.match(step.event.association.target.label,/koonan/i);
      assert.equal(step.event.after_link.reason,'label_not_repeated');
      assert.equal(out.scene.description, reply.scene_description);
      assert.match(out.intent.description, /手冲/);
      assert.match(out.intent.description, /购买/);
      assert.ok(payload.current_view.items.some(n => n.description?.includes('云朵咖啡')));
    }
    if (id === plant && seq === 6) {
      assert.equal(step.delta.app_tree_bytes,'same');
      assert.equal(step.delta.image_bytes,'changed');
      assert.match(step.event.association.target.label,/Morning/);
      assert.equal(step.event.operation,undefined);
      assert.equal(out.intent.candidates[0].support,'inferred');
    }
    if (id === switchApp && seq === 2) {
      assert.equal(step.event.requested_app,'RapidBox');
      assert.equal(out.next_app.status,'unknown_foreground');
      assert.equal(out.scene.task_type,null);
    }
    if (id === switchApp && seq === 3) {
      assert.equal(out.observed.foreground_app_id,'com.rapidbox');
      assert.deepEqual(out.intent.candidates,[]);
    }
  }
}
assert.equal(stats.inputs,52);
assert.equal(stats.socketAttempts,0);
assert.equal(stats.interceptedCalls,104);
assert.equal(sha(readFileSync(file)),checksum);
console.log(JSON.stringify({ observations: 'archived V11 C', proposals: 'simulated only',
  scored: false, archiveUnchanged: true, ...stats }, null, 2));
