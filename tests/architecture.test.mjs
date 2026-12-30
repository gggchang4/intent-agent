import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../demo/', import.meta.url);
const files = new Set();
const edges = new Map();

before(async () => {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (result.url.startsWith('file:')) files.add(result.url);
      const parent = context.parentURL;
      if (parent?.startsWith(root.href) && result.url.startsWith(root.href)) {
        const from = parent.slice(root.href.length);
        if (!edges.has(from)) edges.set(from, new Set());
        edges.get(from).add(result.url.slice(root.href.length));
      }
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
});

test('核心目录只包含入口实际依赖的模块和策略，推理可脱离 HTTP 独立运行', () => {
  const shipped = readdirSync(fileURLToPath(root), { recursive: true, withFileTypes: true })
    .filter(file => file.isFile())
    .map(file => pathToFileURL(join(file.parentPath, file.name)).href);
  for (const url of shipped) assert.match(url, /(?:\.mjs|\/dependency-policy\.json)$/);
  assert.deepEqual(files, new Set(shipped));
});

test('provider, context and observation remain independent of prediction orchestration', () => {
  const allowed = {
    shared: [],
    model: ['shared'],
    observation: ['shared'],
    context: ['shared', 'observation'],
    delivery: ['shared', 'observation'],
    forecast: ['shared', 'observation', 'delivery'],
    prediction: ['shared', 'observation', 'delivery', 'forecast'],
    session: ['shared', 'observation', 'prediction'],
    runtime: ['shared', 'model', 'observation', 'context', 'delivery', 'forecast', 'prediction', 'session']
  };
  assert.ok(edges.has('engine.mjs') && edges.has('server.mjs'));
  for (const [file, imports] of edges) {
    if (!file.includes('/')) continue;
    const [area] = file.split('/');
    for (const imported of imports) {
      const [dependency] = imported.split('/');
      assert.ok(area === dependency || allowed[area]?.includes(dependency), file + ' -> ' + imported);
    }
  }
});

test('the complete production import graph is acyclic', () => {
  const done = new Set();
  const path = new Set();
  function visit(name) {
    if (done.has(name)) return;
    assert(!path.has(name), [...path, name].join(' -> '));
    path.add(name);
    for (const dependency of edges.get(name) ?? []) visit(dependency);
    path.delete(name);
    done.add(name);
  }
  for (const name of edges.keys()) visit(name);
  assert.equal(done.size, files.size);
});
