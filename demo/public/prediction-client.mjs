import { requestOptions, rankingMode, semanticMode } from '../shared/options.mjs';

export function parseEditor(source) {
  let input;
  try {
    input = JSON.parse(source);
  } catch {
    // Native parse errors can include fragments of the pasted trajectory.
    throw Error('输入不是有效的 JSON，请检查引号、逗号和括号。');
  }
  const frames = Array.isArray(input) ? input : input?.frames;
  if (
    !Array.isArray(frames) ||
    !frames.length ||
    !frames.every(f => f && typeof f === 'object' && !Array.isArray(f))
  ) {
    throw Error('请提供非空轨迹数组，或含 frames 的 JSON 对象。');
  }
  return editorInput(input);
}

export function editorInput(data) {
  const item = Array.isArray(data) ? { frames: data } : data;
  return { frames: item.frames, memory: item.memory ?? [], ...requestOptions(item) };
}

export function selectModes(data, ranking, recognition) {
  const input = Array.isArray(data) ? { frames: data } : { ...data };
  const rank = ranking ?? rankingMode(input);
  const mode = recognition ?? semanticMode(input);
  input.semanticFusion = rank === 'off' ? false : rank === 'adaptive' ? undefined : rank;
  input.semanticMode = mode === 'enhanced' ? mode : undefined;
  return input;
}

export function fallbackMessage(error) {
  const reason = {
    unconfigured: '未配置模型',
    unavailable: '模型不可用',
    malformed: '模型回复无效',
    timeout: '模型响应超时',
    cancelled: '请求已取消'
  };
  return (reason[error] ?? '模型推理失败') + '，已保留本地预判。';
}

// The network may split a multibyte character or combine both records.
export async function readPrediction(response, onForecast) {
  if (!response.ok || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    const result = await response.json();
    if (!response.ok || !result.output) throw Error(result.error || '模型没有返回有效结果。');
    return result;
  }
  let buffer = '',
    initial,
    final;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        throw Error('预测响应格式错误。');
      }
      const { stage, ...item } = record ?? {};
      if (stage === 'error') throw Error(item.error);
      if (stage === 'forecast' && !initial && item.output) {
        initial = structuredClone(item.output);
        onForecast(item.output, item.agent2);
      } else if (stage === 'result' && initial && !final && item.output) {
        const packet = item.output;
        if (
          ['session', 'through_seq', 'revision', 'as_of'].some(k => packet[k] !== initial[k]) ||
          packet.observed?.view !== initial.observed?.view ||
          packet.observed?.foreground_app_id !== initial.observed?.foreground_app_id
        ) {
          throw Error('预测版本与本地预判不一致');
        }
        final = item;
      } else throw Error('预测响应顺序无效');
    }
  }
  if (buffer.trim() || !final) throw Error('预测响应中断，已保留本地预判。');
  return final;
}
