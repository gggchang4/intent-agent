import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('核心目录只包含入口实际依赖的模块和策略，推理可脱离 HTTP 独立运行', async () => {
  const root = new URL('../demo/', import.meta.url);
  const files = new Set();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (result.url.startsWith('file:')) files.add(result.url);
      return result;
    }
  });
  try {
    await import('../demo/engine.mjs');
    await import('../demo/agent2.mjs');
    assert.ok(!files.has(new URL('server.mjs', root).href));
    await import('../demo/server.mjs');
  } finally {
    hooks.deregister();
  }
  const shipped = readdirSync(fileURLToPath(root), { recursive: true, withFileTypes: true })
    .filter(file => file.isFile())
    .map(file => pathToFileURL(join(file.parentPath, file.name)).href);
  for (const url of shipped) assert.match(url, /(?:\.mjs|\/dependency-policy\.json)$/);
  assert.deepEqual(files, new Set(shipped));
});
