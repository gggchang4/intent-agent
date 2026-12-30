import { complete } from './model/deepseek.mjs';
import { directiveRequest, predictionRequest } from './context/build.mjs';

async function send({ messages, maxTokens, restore, omitted }, signal) {
  const result = await complete(messages, signal, maxTokens);
  restore(result.proposal);
  if (omitted) result.omittedHistoryViews = omitted;
  return result;
}

export function invoke(payload, features, signal, observation) {
  return send(predictionRequest(payload, features, observation), signal);
}

export function interpret(payload, _features, signal) {
  return send(directiveRequest(payload), signal);
}
