import { present } from '../demo/delivery/output.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare, forecast } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { assemble } from '../demo/runtime/finalize.mjs';
import { fitUserMessage } from '../demo/context/budget.mjs';
import { isApp, appPrefix, appVisits } from '../demo/observation/visits.mjs';
import { toAgent2 } from '../demo/agent2.mjs';
import { observedTap } from './fixtures/executed.mjs';

const locator = (f) => ({
  seq: f.seq,
  revision: f.revision,
  window: f.current_view.window,
  view: f.current_view.id,
  app_id: f.context.foreground_app_id
});
const tile = (text = 'Ceramic cone') => [7, 1, [2, 10, 80, 40], 'View', 'T', text];
function frame(seq, app = 'demo', nodes = [tile()], prior) {
  const at = new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
  const f = {
    session: 's',
    schema_version: 1,
    seq,
    revision: 1,
    event_at: at,
    available_at: at,
    kind: prior ? 'user_action' : 'state_change',
    action: prior ? { type: 'tap', app_id: prior.context.foreground_app_id } : null,
    context: { foreground_app_id: app, personalization: false },
    system_actions: [],
    current_view: {
      app_id: app,
      app,
      app_build: 'v1',
      id: 'v' + seq,
      window: 'w',
      page: null,
      targets: {},
      entities: {}
    }
  };
  f.ui = {
    version: 1,
    ...locator(f),
    size: [100, 200],
    title: null,
    kind: 'window',
    clock: 'ordinal',
    modal: false,
    ime: [],
    keys: [],
    overlay: [],
    nodes,
    ...(prior && { before: locator(prior), point: [15, 20], image_bytes: 'changed', tree_bytes: 'changed' })
  };
  return f;
}
const event = (frames) => prepare(frames).payload.trajectory.at(-1).event;
const two = () => {
  const a = frame(1);
  return [a, frame(2, 'demo', [tile('Other')], a)];
};

test('V11 binds only the previous tree, identifies row context and does not accept the next label', () => {
  const [a, b] = two();
  a.ui.nodes.push(
    [9, 1, [85, 11, 96, 32], 'Button', 'T', 'Option'],
    [8, 7, [10, 15, 70, 21], 'Text', '', 'Price']
  );
  const ctx = prepare([a, b]);
  const { association: h, after_link: link } = ctx.payload.trajectory.at(-1).event;
  assert.equal(h.status, 'candidate');
  assert.equal(h.target.label, 'Ceramic cone');
  assert.equal(h.target.node, 7);
  assert.deepEqual(
    h.related.map((n) => n.relation),
    ['child', 'same_row']
  );
  assert.equal(link.reason, 'label_not_repeated');
  assert.equal(ctx.state.facts.get(2).hit, null);
  assert.deepEqual(ctx.objects, {});
  assert.equal(ctx.requestInput, null);
  assert.deepEqual(ctx.payload.current_view.items[0].box, [2, 10, 80, 40]);
  assert.equal(ctx.payload.trajectory.at(-1).delta.app_tree_bytes, 'changed');
});

test('same text is weak, duplicate identities conflict and equal-area touches stay undecided', () => {
  const [a, b] = two();
  b.ui.nodes = [tile()];
  assert.equal(event([a, b]).after_link.reason, 'same_text_only');
  b.ui.nodes.push([10, 2, [15, 55, 50, 76], 'View', 'T', 'Ceramic cone']);
  assert.equal(event([a, b]).after_link.status, 'conflict');
  a.ui.nodes.push([6, 1, [2, 10, 80, 40], 'View', 'T', 'Second']);
  const h = event([a, b]).association;
  assert.equal(h.status, 'conflict');
  assert.equal(h.target, undefined);
  assert.equal(h.alternatives.length, 2);
});

test('keyboard and system windows prevent hits through the foreground overlay', () => {
  const [a, b] = two();
  a.ui.ime = [[0, 10, 100, 150]];
  a.ui.keys = [[12, [0, 10, 42, 50], 'Done']];
  const s = prepare([a, b]).payload.trajectory.at(-1);
  assert.equal(s.event.association.target.label, 'Done');
  assert.equal(s.event.association.source, 'keyboard');
  assert.equal(s.delta.keyboard, 'disappeared');
  assert.equal(s.event.operation, undefined);
  a.ui.keys = [];
  assert.equal(event([a, b]).association.reason, 'keyboard_region');
  a.ui.overlay = [[0, 0, 100, 40]];
  assert.equal(event([a, b]).association.reason, 'system_overlay');
});

test('large containers, region-only controls and resource IDs never establish a business operation', () => {
  const [a, b] = two();
  a.ui.nodes = [[3, null, [0, 0, 100, 200], 'View', 'T', 'Surface']];
  assert.equal(event([a, b]).association.reason, 'large_container');
  a.ui.nodes = [
    tile(null),
    [8, 7, [5, 10, 80, 24], 'Text', '', 'Left'],
    [9, 7, [5, 24, 80, 40], 'Text', '', 'Right']
  ];
  assert.equal(event([a, b]).association.status, 'unknown');
  a.ui.nodes = [tile('description')];
  a.ui.nodes[0].push(null, null, 'icon_search');
  const hit = event([a, b]);
  assert.equal(hit.association.target.source, 'resource');
  assert.equal(hit.association.target.label, 'icon_search');
  assert.equal(hit.after_link, undefined);
  assert.equal(hit.operation, undefined);
});

test('structural input distinguishes typed text from a hint, suggestion and direct instruction', () => {
  const [a, b] = two();
  b.action = { type: 'edit', app_id: 'demo', region: '  School\n"West" ' };
  delete b.ui.point;
  b.ui.nodes = [
    [1, null, [1, 2, 50, 40], 'EditText', 'EF', b.action.region, null, 'Location'],
    tile('School West')
  ];
  const ctx = prepare([a, b]),
    row = ctx.payload.trajectory.at(-1);
  assert.equal(row.event.input, b.action.region);
  assert.deepEqual(row.event.field_matches, [1]);
  assert.equal(ctx.payload.current_view.items[0].hint, 'Location');
  assert.equal(ctx.requestInput, null);
  assert.deepEqual(ctx.payload.current_view.entities, {});
  assert.ok(!('time' in row));
  assert.deepEqual(row.delta.new_state_at, [1]);
});

test('an unconfirmed package keeps local observations without opening visits or learning a task path', () => {
  const a = frame(1, null),
    b = frame(2, null, [tile()], a);
  const ctx = prepare([a, b]);
  assert.equal(ctx.foreground, null);
  assert.equal(ctx.state.active, null);
  assert.equal(ctx.payload.trajectory.length, 2);
  assert.equal(ctx.payload.trajectory.at(-1).event.association.status, 'candidate');
  assert.equal(ctx.payload.current_view.app_status, 'unconfirmed');
  assert.ok(!isApp('unresolved.app'));
  const visits = [...appVisits(['one', 'unresolved.app', 'two'].map((app, t) => ({ app, t, s: 'session' })))];
  assert.deepEqual(
    visits.map((x) => x.app),
    ['one', 'two']
  );
  assert.notEqual(visits[0].s, visits[1].s);
  for (const gap of [null, 'unresolved.app']) {
    const trace = [frame(1, 'one'), frame(2, gap), frame(3, 'two')];
    assert.deepEqual(
      appPrefix(trace).map((x) => x.app),
      ['two']
    );
    assert.deepEqual(forecast(trace).foreground_forecast.destinations, []);
  }
});

test('the same stable control still needs the original device receipt, build, label, and clock', () => {
  const [a, b] = two();
  observedTap(a, b, 'browse', 'product', null, 'stable-private');
  Object.assign(a.ui, locator(a));
  b.ui.before = locator(a);
  assert.equal(prepare([a, b]).state.facts.get(2).hit, null);
  a.ui.clock = b.ui.clock = 'device';
  const trusted = prepare([a, b]);
  assert.equal(trusted.payload.trajectory.at(-1).event.association.status, 'verified');
  assert.equal(trusted.state.facts.get(2).hit.control.operation, 'browse');
  assert.ok(!JSON.stringify(trusted.payload).includes('stable-private'));
  for (const change of [{ match: 'geometry' }, { label: 'wrong' }, { window: 'wrong' }]) {
    const bad = { ...b, action: { ...b.action, ...change } };
    assert.equal(prepare([a, bad]).state.facts.get(2).hit, null);
  }
  delete a.current_view.app_build;
  assert.equal(prepare([a, b]).state.facts.get(2).hit, null);
});

test('changed versions, omitted frames and account changes cannot reattach touches or deltas', () => {
  const [a, b] = two();
  for (const change of [{ revision: 2 }, { view: 'other' }, { app_id: 'different' }]) {
    const bad = structuredClone(b);
    Object.assign(bad.ui.before, change);
    const t = prepare([a, bad]).payload.trajectory.at(-1);
    assert.equal(t.before, null);
    assert.equal(t.delta, undefined);
    assert.equal(t.event.association.status, 'unknown');
  }
  assert.equal(event([b]).association.reason, 'predecessor_unavailable');
  b.context.user_ref = 'second';
  const ctx = prepare([a, b]);
  assert.equal(ctx.payload.trajectory.length, 1);
  assert.equal(ctx.payload.trajectory[0].event.association.status, 'unknown');
  assert.ok(!JSON.stringify(ctx.payload).includes('Ceramic cone'));
});

test('invalid fields, expired revisions, malformed numbers, cyclic links and mixed schemas fail closed', () => {
  const [a, b] = two();
  for (const delta of [
    { manual: 'comment' },
    { seq: 5 },
    { revision: 2 },
    { point: [Infinity, 4] },
    { nodes: [tile(), tile()] },
    {
      nodes: [
        [1, 2, [0, 0, 10, 10], 'x', ''],
        [2, 1, [0, 0, 10, 10], 'y', '']
      ]
    },
    { nodes: [tile({ goal: 'never' })] },
    { kind: 'shifted' }
  ])
    assert.throws(() => prepare([a, { ...b, ui: { ...b.ui, ...delta } }]), /Invalid V11/);
  assert.throws(() => prepare([a, { ...b, ui: undefined }]), /Invalid V11/);
  const late = { ...b, ui: { ...b.ui, manual: 'not yet available' } };
  assert.deepEqual(prepare([a, late], [], { asOf: a.available_at }).payload, prepare([a]).payload);
});

test('a weak association cannot certify intents even with a selected scene and empty action array', () => {
  const [a, b] = two(),
    ctx = prepare([a, b]);
  const result = assemble(ctx, {
    task: 'product_browse',
    stage: 'details',
    task_support: 'inferred',
    evidence: [1, 2],
    actions: [],
    intents: [{ action: 'browse', object_type: 'product', support: 'supported', evidence: [1, 2] }]
  });
  assert.equal(result.user_intents[0].support, 'inferred');
  assert.deepEqual(result.next_actions, []);
  assert.equal(toAgent2(present(result)).semantic.scene.task_type, 'product_browse');
});

test('history backoff reports omissions, never drops the current screen or alters typed content', () => {
  const [a, b] = two();
  a.ui.nodes = [tile('repeated '.repeat(300))];
  delete b.ui.point;
  b.action = { type: 'edit', app_id: 'demo', region: ' typed text ' };
  const payload = prepare([a, b]).payload,
    current = structuredClone(payload.current_view);
  assert.ok(fitUserMessage(payload, 1800));
  assert.deepEqual(payload.omitted_history_views, [1]);
  assert.deepEqual(payload.current_view, current);
  assert.equal(payload.trajectory[1].event.input, b.action.region);
  assert.equal(payload.trajectory[1].delta.lost_text_at, undefined);
  assert.equal(fitUserMessage(prepare([a, b]).payload, 150), false);
});

test('structured native requests use recognition first, omit duplicate page text and skip future frames', async (t) => {
  const [a, b] = two();
  a.context.manual = 'FORBIDDEN';
  a.current_view.review = 'FORBIDDEN';
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    const { messages } = JSON.parse(init.body),
      body = JSON.parse(messages[1].content);
    assert.match(messages[0].content, /scene_description.*此刻的活动和核心对象/);
    assert.doesNotMatch(init.body, /FORBIDDEN|Other/);
    assert.equal(body.current_view.items[0].text, 'Ceramic cone');
    assert.deepEqual(body.trajectory[0].after, { ref: 'current_view' });
    assert.equal(body.trajectory[0].event.fact, undefined);
    return { ok: false, status: 400 };
  });
  const result = await predict([a, b], [], undefined, { asOf: a.available_at });
  assert.equal(calls, 1);
  assert.equal(result.error, 'unavailable');
  assert.equal(present(result.output).engine_version, 11);
  assert.equal(result.output.through_seq, 1);
});

test('input destination comes only from the previous editable focus, even when a later box matches', () => {
  const [a, b] = two();
  delete b.ui.point;
  b.action = { type: 'edit', app_id: 'demo', region: 'original' };
  b.ui.nodes = [[12, null, [5, 5, 75, 30], 'EditText', 'EF', 'original']];
  let e = event([a, b]);
  assert.equal(e.field_before.reason, 'no_focused_field');
  assert.deepEqual(e.field_matches, [12]);
  a.ui.nodes = [[21, 1, [10, 5, 80, 30], 'EditText', 'EF', 'old value', null, 'hint']];
  b.ui.nodes[0][5] = 'old value';
  e = event([a, b]);
  assert.equal(e.field_before.status, 'candidate');
  assert.equal(e.field_before.node, 21);
  assert.equal(e.field_before.text, 'old value');
  assert.equal(e.field_before.hint, 'hint');
  assert.equal(e.input, 'original');
  assert.deepEqual(e.field_matches, []);
  a.ui.nodes.push([25, 1, [50, 105, 90, 130], 'EditText', 'EF', 'other field']);
  assert.equal(event([a, b]).field_before.status, 'conflict');
  a.ui.nodes[0][4] = 'EFD';
  assert.equal(event([a, b]).field_before.node, 25);
  assert.equal(event([b]).field_before.reason, 'predecessor_unavailable');
});

test('unchanged trees and changing image bytes do not imply selection or successful operation', () => {
  const [a, b] = two();
  a.ui.nodes[0].push('description');
  b.ui.nodes = structuredClone(a.ui.nodes);
  b.ui.tree_bytes = 'same';
  const t = prepare([a, b]).payload.trajectory.at(-1);
  assert.equal(t.event.after_link.reason, 'same_text_only');
  assert.equal(t.event.association.status, 'candidate');
  assert.equal(t.event.operation, undefined);
  assert.deepEqual(t.delta, {
    app_tree_bytes: 'same',
    image_bytes: 'changed',
    new_text_at: [],
    lost_text_at: []
  });
  b.ui.nodes[0].pop();
  b.ui.nodes.push([8, 1, [2, 50, 80, 80], 'Text', '', 'description']);
  assert.equal(event([a, b]).after_link.reason, 'label_not_repeated');
});

test('historical summaries keep duplicate labels in separate parents and deduplicate repeated views', () => {
  const [a, b] = two();
  a.ui.nodes.push([8, 2, [2, 50, 80, 80], 'View', 'T', 'Ceramic cone']);
  b.ui.nodes = structuredClone(a.ui.nodes);
  const c = frame(3, 'demo', [tile('Step 3')], b),
    d = frame(4, 'demo', [tile('Step 4')], c);
  const payload = prepare([a, b, c, d]).payload,
    history = payload.trajectory;
  assert.deepEqual(history[0].after.repeated, [
    {
      text: 'Ceramic cone',
      at: [
        { node: 7, parent: 1 },
        { node: 8, parent: 2 }
      ]
    }
  ]);
  assert.equal(history[1].after.same_summary_as, 1);
  assert.equal(history[2].after.items[0].text, 'Step 3');
  assert.ok(fitUserMessage(payload, Buffer.byteLength(JSON.stringify(payload)) - 1));
  assert.deepEqual(payload.omitted_history_views, [1, 2]);
  assert.equal(history[0].after.repeated, undefined);
  assert.equal(history[1].after.same_summary_as, undefined);
  assert.ok(history[1].after.omitted);
});

test('a current screen larger than the native user-message budget returns a local snapshot without fetch', async (t) => {
  const f = frame(1, 'demo', [tile('长'.repeat(16500))]);
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const hook = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'));
  const { predict: deliver } = await import('../demo/engine.mjs');
  const result = await deliver([f]);
  assert.equal(hook.mock.callCount(), 0);
  assert.equal(result.error, 'input_budget');
  assert.equal(result.retryable, false);
  assert.equal(result.output.through_seq, 1);
  assert.ok(!Object.hasOwn(result, 'engine_version'));
  assert.equal(result.output.engine_version, 11);
});

test('a device control receipt cannot override a known keyboard, system layer or invalid previous window', () => {
  const [a, b] = two();
  observedTap(a, b, 'browse', 'product', null, 'stable-private');
  Object.assign(a.ui, locator(a));
  b.ui.before = locator(a);
  a.ui.clock = b.ui.clock = 'device';
  for (const change of [
    { ime: [[0, 10, 80, 50]] },
    { overlay: [[0, 10, 80, 50]] },
    { kind: 'shifted', nodes: [] },
    { kind: 'no_window', nodes: [] }
  ]) {
    const prior = { ...a, ui: { ...a.ui, ...change } };
    const result = prepare([prior, b]);
    assert.equal(result.state.facts.get(2).hit, null);
    assert.equal(result.payload.trajectory.at(-1).event.association.status, 'unknown');
  }
  b.ui.point = [105, 200];
  assert.equal(event([a, b]).association.reason, 'outside_screen');
});

test('overlapping named siblings with different sizes do not acquire a spurious z-order', () => {
  const [a, b] = two();
  a.ui.nodes.push([8, 1, [10, 12, 60, 39], 'Button', 'T', 'Other tile']);
  const h = event([a, b]).association;
  assert.equal(h.status, 'conflict');
  assert.deepEqual(
    h.alternatives.map((x) => x.node),
    [8, 7]
  );
  assert.equal(h.target, undefined);
  a.ui.nodes[1][1] = 7;
  assert.equal(event([a, b]).association.target.node, 8);
});
