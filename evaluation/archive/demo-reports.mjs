import { readFileSync } from 'node:fs';

// The workbench still serves the first run and the V7 fallback. Keep a single
// copy of every historical report and fail loudly if a fixture disappears.
const offline = ['', '-v2', '-v3', '-v4', '-v6'].flatMap(v => ['report' + v, 'holdout' + v]);
const served = ['first-run', 'report-v7', 'holdout-v7'];
export const reportNames = [...offline, ...served];

export function readReport(name) {
  if (!reportNames.includes(name)) throw Error('未知合成档案 ' + name);
  const base = served.includes(name) ? '../../demo/results/' : './demo/';
  return JSON.parse(readFileSync(new URL(base + name + '.json', import.meta.url), 'utf8'));
}
