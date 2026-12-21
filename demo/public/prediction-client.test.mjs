import test from 'node:test';
import assert from 'node:assert/strict';
import { editorInput, parseEditor, readPrediction, selectModes, fallbackMessage } from './prediction-client.mjs';

test('输入格式错误只提示修正方法，不回显粘贴内容', () => {
  assert.throws(() => parseEditor('private-raw'), { message: '输入不是有效的 JSON，请检查引号、逗号和括号。' });
  for (const input of [null, 1, [], [null], [[]], { frames: 'text' }]) {
    assert.throws(() => parseEditor(JSON.stringify(input)), /非空轨迹/);
  }
  assert.deepEqual(parseEditor('[{}]'), editorInput({ frames: [{}] }));
});

test('兼容旧预设，编辑器可以分别控制语义和排序，粘贴轨迹不继承其他案例记忆', () => {
  const input = { frames: [{}], semanticFusion: 'grounded', observation: { seq: 1 }, gold: 'not public' };
  assert.deepEqual(selectModes(input), { ...input, semanticMode: 'enhanced', semanticFusion: 'llm_final' });
  const enhanced = editorInput(selectModes(input, 'off'));
  assert.equal(enhanced.semanticFusion, false);
  assert.equal(enhanced.semanticMode, 'enhanced');
  assert.deepEqual(enhanced.observation, { seq: 1 });
  assert.equal(enhanced.gold, undefined);
  assert.equal(editorInput(selectModes(input, 'llm_final', 'standard')).observation, undefined);
  assert.deepEqual(editorInput(input.frames).memory, []);
  assert.equal(input.semanticFusion, 'grounded');
  assert.match(fallbackMessage('unconfigured'), /本地预判/);
});

test('逐字节读取中文预判和完整结果，拒绝混合版本、截断和乱序的响应', async () => {
  const make = rows => {
    const stream = new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(rows.map(row => JSON.stringify(row) + '\n').join(''));
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      }
    });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
  };
  const first = { stage: 'forecast', output: { session: '预判', through_seq: 1 } };
  const last = { stage: 'result', output: { ...first.output, summary: '本地结果' } };
  const events = [];
  const result = await readPrediction(make([first, last]), output => events.push(output));
  assert.deepEqual(events, [first.output]);
  assert.deepEqual(result.output, last.output);
  const detached = await readPrediction(make([first, last]), output => {
    output.session = 'changed';
  });
  assert.deepEqual(detached.output, last.output);
  const broken = new Response('private-raw\n', { headers: { 'content-type': 'application/x-ndjson' } });
  await assert.rejects(
    readPrediction(broken, () => {}),
    { message: '预测响应格式错误。' }
  );
  for (const lines of [
    [first],
    [last, first],
    [first, first],
    [first, last, last],
    [first, { ...last, output: { ...last.output, through_seq: 2 } }]
  ]) {
    await assert.rejects(
      readPrediction(make(lines), () => {}),
      /预测/
    );
  }
});
