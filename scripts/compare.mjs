import { predictOriginal, predict } from '../demo/engine.mjs';
import { primaryIntent } from '../demo/intents.mjs';
import { prepareInput } from '../demo/observation.mjs';
import { isCurrent } from '../demo/snapshot.mjs';
import { primaryCases } from '../tests/fixtures/cases.mjs';
import { extraCases } from '../tests/fixtures/cases-extra.mjs';
import { holdoutCases } from '../tests/fixtures/holdout.mjs';
import dependency from '../tests/fixtures/dependency.json' with { type: 'json' };

// These fixtures label the control. Resolve its operation and object on this exact revision.
function matchesAction(actual, expected) {
  return !!actual && !!expected && actual.type === expected.type && actual.target_id === expected.target_id &&
    actual.operation === expected.operation && actual.object_id === expected.object_id;
}

function matchesTask(output, gold, expected, ctx) {
  const next = output.next_tasks[0];
  if (next?.task_type !== gold.next_task_type || next.transition !== gold.transition) return false;
  const via = output.next_actions.find(a => a.id === next.via_action_id);
  if (!matchesAction(via, expected) || next.object_id !== expected.object_id) return false;
  const path = ctx.branches.find(b =>
    b.type === next.task_type && b.transition === next.transition && b.via === expected.key);
  if (!path || (path.app_id != null && path.app_id !== next.app_id)) return false;
  if (next.transition === 'new') return next.resume_task_id === null;
  const prior = output.suspended_tasks.find(t => t.id === next.resume_task_id);
  const source = ctx.events.find(e => e.seq === path.seq);
  return prior?.task_type === next.task_type && prior.app_id === next.app_id && prior.evidence.includes(path.seq) &&
    (!source?.conversation_ref || source.conversation_ref === prior.conversation_ref);
}

function metadata({ model, tokens, latency_ms, error, output }, last) {
  const valid = isCurrent(output, last) && output.as_of === last.available_at &&
    ['user_intents', 'next_actions', 'next_tasks', 'suspended_tasks'].every(k => Array.isArray(output[k])) &&
    output.prediction_status === (output.next_actions.length || output.next_tasks.length ? 'ranked' : 'abstained');
  return { model, tokens: tokens ?? null, latency_ms, error: error ?? (valid ? null : 'invalid_snapshot') };
}

export function score({ frames, gold }, result) {
  const ctx = prepareInput(frames);
  const meta = metadata(result, ctx.last);
  const out = !meta.error && result.output;
  const expected = gold.action && ctx.options.find(a =>
    a.type === gold.action.type && a.target_id === gold.action.target_id);
  const first = out && out.next_actions[0];
  const next = out && out.next_tasks[0];
  const task = out ? out.current_task?.task_type ?? null : null;
  const stage = out ? out.current_task?.stage ?? null : null;
  const intent = out ? primaryIntent(out)?.intent_type ?? null : null;
  const hit = matchesAction(first, expected);
  // null excludes inapplicable metrics. A failed prediction always counts as a miss.
  const scores = {
    task: !!out && task === gold.task_type,
    stage: !!out && stage === gold.stage,
    intent: !!out && intent === gold.intent,
    action: gold.action ? hit : null,
    action_top3: gold.action ? !!out && out.next_actions.slice(0, 3).some(a => matchesAction(a, expected)) : null,
    abstention: gold.action ? null : !!out && out.next_actions.length === 0,
    next_task: gold.next_task_type ? !!out && matchesTask(out, gold, expected, ctx) : null,
    next_task_abstention: gold.next_task_type ? null : !!out && out.next_tasks.length === 0,
    on_time: gold.action ? hit && meta.latency_ms >= 0 && meta.latency_ms < gold.observed_delay_ms : null
  };
  return {
    ...meta, task, stage, intent,
    action: first ? { type: first.type, target_id: first.target_id } : null,
    next_task_type: next?.task_type ?? null, transition: next?.transition ?? null, scores
  };
}

export function summarize(rows) {
  const successes = rows.filter(r => !r.error);
  const times = successes.map(r => r.latency_ms).sort((a, b) => a - b);
  const percentile = q => times[Math.ceil(times.length * q) - 1] ?? null;
  const metrics = {};
  for (const key of Object.keys(rows[0].scores)) {
    const values = rows.map(r => r.scores[key]).filter(value => value !== null);
    metrics[key] = { hits: values.filter(Boolean).length, total: values.length };
  }
  const tokens = { input: 0, output: 0, missing: 0 };
  for (const r of rows) {
    if (!Number.isFinite(r.tokens?.input) || !Number.isFinite(r.tokens?.output)) tokens.missing++;
    else {
      tokens.input += r.tokens.input;
      tokens.output += r.tokens.output;
    }
  }
  return {
    n: rows.length, failed: rows.length - successes.length, local: successes.filter(r => r.model === 'local').length,
    ...metrics, p50_ms: percentile(0.5), p95_ms: percentile(0.95), tokens
  };
}

const engines = { original: predictOriginal, direct: predict };
const both = rows => Object.fromEntries(Object.keys(engines).map(name => [name, summarize(rows.map(r => r[name]))]));

async function pair(index, id, evaluate) {
  const order = Object.entries(engines);
  if (index % 2) order.reverse();
  const results = {};
  for (const [name, run] of order) {
    console.error(`[${index + 1}] ${id} ${name}`);
    results[name] = await evaluate(run);
  }
  return results;
}

async function compare() {
  const cases = [];
  for (const row of [...primaryCases, ...extraCases, ...holdoutCases]) {
    const { id, frames, memory, gold } = row;
    const results = await pair(cases.length, id, async run => score(row, await run(frames, memory)));
    cases.push({ id, holdout: holdoutCases.includes(row), gold, ...results });
  }
  const application = await compareApplication(cases.length);
  return { summary: both(cases), holdout: both(cases.filter(r => r.holdout)), application, cases };
}

// Only this separate fixture has a labeled next app. Both engines use their default policy.
export async function compareApplication(index = 0) {
  const { frames, installedApps, appProfiles, expected } = dependency;
  const apps = await pair(index, 'dependency', async run => {
    const result = await run(frames, [], undefined, { installedApps, appProfiles });
    const meta = metadata(result, frames.at(-1));
    const top = meta.error ? null : result.output.foreground_forecast?.destinations[0]?.app_id ?? null;
    const source = meta.error ? null : result.ranking?.source ?? 'original';
    return { ...meta, top, source, hit: source !== 'fallback' && top === expected };
  });
  return { expected, ...apps };
}

if (import.meta.main) console.log(JSON.stringify(await compare(), null, 2));
