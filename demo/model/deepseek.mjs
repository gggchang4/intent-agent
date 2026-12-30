import { performance } from 'node:perf_hooks';
import { InferenceError } from '../shared/inference-error.mjs';

const model = process.env.DEEPSEEK_API_MODEL || 'deepseek-flash';

// The transport sees no observation, binding tables or session state.
export async function complete({ system, user }, signal, maxTokens = 850) {
  const key = process.env.DEEPSEEK_API_KEY;
  const base = new URL(process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com');
  if (!key || base.origin !== 'https://api.deepseek.com')
    throw new InferenceError('unconfigured', '请在本地配置 DeepSeek 接口');
  const start = performance.now();
  const res = await fetch(new URL('/chat/completions', base), {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model, temperature: 0, thinking: { type: 'disabled' }, max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    })
  });
  if (!res.ok)
    throw new InferenceError('unavailable', 'DeepSeek HTTP ' + res.status, [429, 502, 503, 504].includes(res.status));
  const response = await res.json();
  let proposal;
  try {
    proposal = JSON.parse(response.choices[0].message.content);
  } catch {
    throw new InferenceError('malformed', '模型未返回完整 JSON');
  }
  return {
    proposal, model: response.model, latency_ms: Math.round(performance.now() - start),
    tokens: { input: response.usage?.prompt_tokens, output: response.usage?.completion_tokens }
  };
}
