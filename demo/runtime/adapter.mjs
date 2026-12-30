import { complete as deepseek } from '../model/deepseek.mjs';
import { directiveRequest, predictionRequest } from '../context/build.mjs';

// Inject a transport below message projection. A logger, mock or alternative
// provider cannot accidentally change the observation or the execution plan.
export function modelAdapter({ surfaces, state, prefix, requestInput, features }, complete = deepseek) {
  const observation = { surfaces, state, prefix, requestInput, features };
  // Build synchronously inside the async call. A projection failure must
  // participate in the same cancellation race as a rejected provider call.
  const adapt = build => async (payload, features, signal) => {
    const { messages, maxTokens, restore, omitted } = build(payload, features, observation);
    const { proposal: raw, model, tokens, latency_ms } = await complete(messages, signal, maxTokens);
    const proposal = structuredClone(raw);
    restore(proposal);
    return { proposal, model, tokens, latency_ms, ...(omitted && { omittedHistoryViews: omitted }) };
  };
  return { predict: adapt(predictionRequest), interpret: adapt(directiveRequest) };
}
