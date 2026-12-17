import { performance } from 'node:perf_hooks';
import { writeFile, mkdir } from 'node:fs/promises';
import { predict,engineVersion } from './engine.mjs';
import { labels, model } from './model.mjs';
import { primaryCases } from './cases.mjs';
import { extraCases } from './cases-extra.mjs';
import { score, summarize } from './score.mjs';
import { holdoutCases } from './holdout.mjs';
const holdout = process.argv.includes('--holdout');
const cases = holdout ? holdoutCases : [...primaryCases, ...extraCases];
const noMemory = process.argv.includes('--no-memory');
const results = [];
let cursor = 0;
const target = new URL('./results/', import.meta.url);
await mkdir(target, { recursive:true });
const startedAt = new Date().toISOString();

async function run() {
  while (cursor < cases.length) {
    const slot = cursor++;
    const item = cases[slot];
    const memory = noMemory ? [] : item.memory;
    const start = performance.now();
    let run;
    try {
      try { run = await predict(item.frames,memory); }
      catch (first) {
        if (!/HTTP (429|502|503|504)|timeout|timed out|fetch failed/i.test(first.message)) throw first;
        run = await predict(item.frames,memory);
        run.retry = first.message;
        run.latency_ms = Math.round(performance.now()-start);
      }
    } catch (e) {
      run={output:null, error:e.message, latency_ms:Math.round(performance.now()-start)};
    }
    const row = { ...item, memory, ...run };
    row.scores=score(row);
    results[slot]=row;
    const o=run.output;
    console.log([item.id,run.error ?? 'OK', run.latency_ms,o?.current_task?.task_type,o?.current_task?.stage,
      o?.user_intents[0]?.intent_type,o?.next_actions[0]?.target_id,o?.next_tasks[0]?.task_type,
      Object.entries(row.scores).filter(([k,v])=>v===false && k!=='on_time').map(([k])=>k).join(',')].join(' | '));
  }
}
if (process.env.AGENT1_REUSE_V1==='1') await run();
else await Promise.all([run(),run()]);
const report={model,started_at:startedAt,generated_at:new Date().toISOString(),
  prompt_version:'2',engine_version:engineVersion,cases:results,labels,metrics:summarize(results)};
console.log(report.metrics);
const file=(holdout?'holdout':noMemory?'no-memory':'report')+'-v'+engineVersion+'.json';
await writeFile(new URL(file,target), JSON.stringify(report,null,2)+'\n');
if (report.metrics.failed) process.exitCode=1;
