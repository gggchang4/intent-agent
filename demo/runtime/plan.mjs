import { modelAdapter } from './adapter.mjs';
import { rankingInput } from '../forecast/ranking/input.mjs';
import { checkedSignals, semanticInput } from '../context/signals.mjs';
import { localProposal } from '../observation/requests.mjs';
import { publicRankingModes, rankingMode } from './options.mjs';

const modes = new Set([...publicRankingModes, 'intent', 'task', 'joint']);

// Resolve once, before invoking the model. The historical "grounded" preset
// turns on both enhanced recognition and final ranking; either can run alone.
export function predictionPlan(ctx, options, adapter) {
  const builtIn = adapter === undefined;
  const requested = rankingMode(options);
  if (!modes.has(requested)) throw Error('未知语义融合模式');
  // Structured recognition never asks the LLM for a destination or reorders
  // the local forecast from hypotheses. Keep legacy experiments independent.
  const mode = ctx.structured ? 'off' : requested;
  const finalOrder = mode === 'llm_final';
  const multiple = ctx.foreground?.candidate_count >= 2;
  const shortcut = builtIn && !ctx.features && !(finalOrder && multiple);
  const request = shortcut && options.resolveRequests !== false && ctx.request;
  const deferred = shortcut && !ctx.requestInput && !ctx.last.context.explicit_action &&
    ctx.last.action?.type === 'edit' && ctx.last.action.composing === true;
  const local = request || (deferred ? { task: null, intents: [], actions: [] } :
    shortcut && !ctx.structured && localProposal(ctx));
  const ranking = rankingInput(ctx, options, { mode, finalOrder, multiple, local });
  const signals = ctx.features?.input ? checkedSignals(ctx.prefix, options.observation) : null;
  const payload = semanticInput(ranking.payload, ctx, ctx.features, signals);
  const provider = builtIn ? modelAdapter(ctx) : { predict: adapter };
  const reader = options.interpret ?? provider.interpret;
  if (reader != null && typeof reader !== 'function') throw Error('语义解析适配器必须是函数');
  const shareable = builtIn && !local && !ctx.requestInput && !ctx.features && !ctx.structured &&
    !ctx.last.context.explicit_action;
  return {
    ...ranking, payload, deferred, request, local,
    builtIn, shareable, predict: provider.predict,
    reader: ctx.requestInput && !ctx.providedEvidence && !local ? reader : null
  };
}
