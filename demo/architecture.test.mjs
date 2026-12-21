import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Follow real imports, including indirect ones. The live engine and the Agent 2
// projection must run without the workbench, training, reports or device logs.
test('运行时入口不依赖回放、训练代码或演示数据', async () => {
  const root = new URL('./', import.meta.url).href;
  const forbidden =
    /^(?:public\/|results\/|cases(?:-extra)?\.|holdout\.|score\.|run\.|server\.|joint[.-]|sequence[.-]|recognizer\.|.*\.test\.)/;
  const imports = new Set();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (result.url.startsWith('file:')) imports.add(result.url);
      return result;
    }
  });
  try {
    await import('./engine.mjs');
    await import('./agent2.mjs');
  } finally {
    hooks.deregister();
  }
  for (const url of imports) {
    assert.ok(url.startsWith(root), url);
    assert.doesNotMatch(url.slice(root.length), forbidden);
  }
});
