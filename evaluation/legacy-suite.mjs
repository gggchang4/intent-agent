// Run just the original test files with --import (see protocol.md). No checkout changes.
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
const root = new URL('../tests/', import.meta.url).href;
registerHooks({
  load(url, context, next) {
    if (url.startsWith(root) && url.endsWith('.test.mjs')) {
      const file = url.slice(root.length);
      const source = execFileSync('git', ['show', '7a08db6:tests/' + file]);
      return { format: 'module', source, shortCircuit: true };
    }
    return next(url, context);
  }
});
