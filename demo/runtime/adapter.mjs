import { complete as deepseek } from '../model/deepseek.mjs';
import { directiveRequest, predictionRequest } from '../context/build.mjs';

// Inject a transport below message projection. A logger, mock or alternative
// provider cannot accidentally change the observation or the execution plan.
export function modelAdapter({ surfaces, state, prefix, requestInput, features }, complete = deepseek) {
  const observation = { surfaces, state, prefix, requestInput, features };
  async function send({ messages, maxTokens, restore, omitted }, signal) {
    const result = await complete(messages, signal, maxTokens);
    const proposal = structuredClone(result.proposal);
    restore(proposal);
    return { ...result, proposal, ...(omitted && { omittedHistoryViews: omitted }) };
  }
  return {
    predict(payload, features, signal) {
      return send(predictionRequest(payload, features, observation), signal);
    },
    interpret(payload, _features, signal) {
      return send(directiveRequest(payload), signal);
    }
  };
}
