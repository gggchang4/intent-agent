export function contextMode(options) {
  const mode = options.contextMode === undefined ? 'native' : options.contextMode;
  if (mode !== 'native' && mode !== 'aix') throw Error('未知上下文构建模式');
  return mode;
}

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
  if (body.contextMode !== undefined) options.contextMode = contextMode(body);
  if (!publicRankingModes.includes(rankingMode(body))) {
    throw Error('未知应用排序模式');
  }
  for (const key of ['semanticFusion', 'semanticMode', 'timeoutMs']) copy(key);
  if (semanticMode(body) === 'enhanced') copy('observation');
  return options;
}
