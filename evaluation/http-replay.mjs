// Offline end-to-end check. Bind only to loopback, use exact frozen model
// replies and print counts only. No request, capture or report is persisted.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createDemoServer } from '../demo/server.mjs';
import { predict, forecast } from '../demo/engine.mjs';
import { toAgent2, readAgent2 } from '../demo/agent2.mjs';
import { bindSignals } from '../demo/semantic-options.mjs';
import { editorInput, readPrediction } from '../demo/public/prediction-client.mjs';
import { naturalRows, captures, keyOf } from './ablation-capture.mjs';
import { clocked, inputs, settings, v8entry } from './llm-final-data.mjs';
import paired from './llm-final-results.json' with { type: 'json' };
import ablation from './ablation-results.json' with { type: 'json' };

const json = value => JSON.parse(JSON.stringify(value));
const equal = (actual, expected, message) => assert.ok(isDeepStrictEqual(actual, json(expected)), message);
const gate = { enabled: true, nowMs: 0, deadlineMs: 1 };

// Optional comparison against an exported, trusted pre-refactor tree. Compare
// every packet, not only aggregate hit counts. Transport metadata may evolve.
async function baselineCheck(directory) {
  const module = name => import(pathToFileURL(resolve(directory, 'demo', name)).href);
  const old = await module('engine.mjs');
  const handoff = await module('agent2.mjs');
  return async (frames, options, frozen, request, local, output) => {
    let input;
    const before = await old.predict(
      frames,
      [],
      async (payload, features) => {
        input = JSON.stringify([payload, features]);
        return structuredClone(frozen);
      },
      options
    );
    assert.ok(input === request, 'Model inputs changed');
    const prior = old.forecast(frames, options).foreground_forecast;
    assert.ok(isDeepStrictEqual(prior, local.foreground_forecast), 'Local forecast changed');
    assert.ok(isDeepStrictEqual(before.output, output), 'Final snapshot changed');
    assert.ok(
      isDeepStrictEqual(handoff.toAgent2(before.output).semantic, toAgent2(output).semantic),
      'Agent 2 semantic projection changed'
    );
  };
}

async function replay(root, compare) {
  const rows = await naturalRows(root);
  const cache = captures();
  let adapter;
  const server = createDemoServer((frames, history, _, options) => {
    assert.equal(typeof adapter, 'function');
    return predict(frames, history, adapter, options);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const headers = { origin, 'content-type': 'application/json' };
  const totals = {};
  try {
    for (const { row, signals } of rows) {
      for (const screen of [false, true]) {
        if (screen && !row.hasUI) continue;
        const frames = inputs(row, screen);
        const recorded = screen ? row.input : row.firstInput;
        const last = frames.at(-1);
        const local = forecast(frames, settings(row));
        const variants = screen ? ['grounded'] : [undefined, 'llm_final', 'grounded'];
        for (const semanticFusion of variants) {
          const observation =
            semanticFusion === 'grounded' ? bindSignals(last, screen ? signals.view : signals.entry) : undefined;
          const options = { ...settings(row), semanticFusion, observation };
          let frozen, key, request;
          const lookup = (payload, features) => keyOf(clocked(payload, frames, recorded), features);
          const expected = await predict(
            frames,
            [],
            async (payload, features) => {
              if (compare) request = JSON.stringify([payload, features]);
              key = lookup(payload, features);
              frozen = (semanticFusion ? cache : v8entry).get(key);
              return structuredClone(frozen);
            },
            options
          );
          if (!frozen && semanticFusion === 'grounded') continue;
          assert.ok(frozen && !expected.error, 'Required archived reply missing');
          if (compare) await compare(frames, options, frozen, request, local, expected.output);
          let calls = 0,
            previews = 0;
          adapter = async (payload, features) => {
            calls++;
            assert.ok(lookup(payload, features) === key, 'HTTP changed the model input');
            return structuredClone(frozen);
          };
          const body = JSON.stringify(editorInput({ frames, ...options }));
          const response = await fetch(origin + '/api/predict?stream=1&include=agent2', {
            method: 'POST',
            headers,
            body,
            redirect: 'error'
          });
          assert.equal(response.status, 200);
          const final = await readPrediction(response, (packet, agent2) => {
            previews++;
            equal(packet, local, 'Local forecast mismatch');
            equal(agent2, toAgent2(local), 'Local Agent 2 mismatch');
          });
          assert.equal(previews, 1);
          assert.equal(calls, 1);
          assert.equal(final.error, null);
          equal(final.output, expected.output, 'HTTP changed the prediction');
          equal(final.agent2, toAgent2(expected.output), 'Agent 2 projection mismatch');
          assert.ok(readAgent2(final.agent2, last, gate));
          const name = screen ? 'groundedTree' : (semanticFusion ?? 'v8');
          const group = (totals[name] ??= { count: 0, over64k: 0, top1: 0 });
          group.count++;
          if (Buffer.byteLength(body) > 64000) group.over64k++;
          if (final.agent2.semantic.app_forecast?.destinations[0]?.app_id === row.y) group.top1++;
        }
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  const { n, methods } = paired.entry.all;
  const entry = ablation.entry.arms['111'].all,
    tree = ablation.tree.arms['111'].all;
  const check = (name, n, hits) => assert.deepEqual([totals[name].count, totals[name].top1], [n, hits]);
  check('v8', n, methods.baseline.top1);
  check('llm_final', n, methods.final.top1);
  check('grounded', entry.n, entry.top1);
  check('groundedTree', tree.n, tree.top1);
  return totals;
}

if (import.meta.main) {
  const [root, flag, option, directory, ...extra] = process.argv.slice(2);
  assert.ok(
    root && flag === '--check' && (!option || (option === '--baseline' && directory)) && !extra.length,
    'node evaluation/http-replay.mjs <recordings> --check [--baseline <exported-tree>]'
  );
  const compare = directory && (await baselineCheck(directory));
  const totals = await replay(root, compare);
  console.log(totals);
  if (compare)
    console.log(
      'Pre-refactor packet comparisons:',
      Object.values(totals).reduce((n, row) => n + row.count, 0)
    );
}
