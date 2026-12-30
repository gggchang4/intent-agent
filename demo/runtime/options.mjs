export function semanticMode(options) {
  const mode = options.semanticMode ?? (options.semanticFusion === 'grounded' ? 'enhanced' : 'standard');
  if (!['standard', 'enhanced'].includes(mode)) throw Error('未知语义识别模式');
  return mode;
}

export const publicRankingModes = Object.freeze(['adaptive', 'off', 'dependency', 'shadow', 'llm_final']);

export function rankingMode(options) {
  const choice = options.semanticFusion ?? 'adaptive';
  return choice === 'grounded' ? 'llm_final' : choice === false ? 'off' : choice;
}

export function requestOptions(body, local = false) {
  const options = { asOf: body.asOf };
  const copy = name => {
    if (body[name] !== undefined) options[name] = body[name];
  };
  for (const key of ['foregroundHistory', 'installedApps', 'prefixOnly', 'appProfiles']) copy(key);
  if (local) return options;
  if (!publicRankingModes.includes(rankingMode(body))) {
    throw Error('未知应用排序模式');
  }
  for (const key of ['semanticFusion', 'semanticMode', 'timeoutMs']) copy(key);
  if (semanticMode(body) === 'enhanced') copy('observation');
  return options;
}

// I = visible observations, V = vocabulary, R = evidence-first reasoning.
export const allFeatures = Object.freeze({ input: true, vocabulary: true, reasoning: true });
export function featuresFor(options) {
  const mode = semanticMode(options);
  const value = options.semanticFeatures ?? (mode === 'enhanced' ? allFeatures : null);
  if (value === null) return null;
  if (
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(k => !Object.hasOwn(allFeatures, k) || typeof value[k] !== 'boolean')
  )
    throw Error('Invalid semantic features');
  if (!Object.values(value).some(Boolean)) return null;
  return Object.freeze({ ...value });
}
