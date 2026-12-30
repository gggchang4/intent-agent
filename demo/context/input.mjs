import { branchesFor } from '../observation/compatibility.mjs';
import { isApp } from '../observation/visits.mjs';
import { publicContext, displayName } from '../observation/public.mjs';

// The compatibility branch list is lazy and only projected for external callers.
// Keep the local fact map and the session cursor out of adapter input.
export function modelInput(observation, includeBranches) {
  const { state, structured, last, v, allowHistory, options, memory } = observation;
  const context = publicContext(last.context, allowHistory);
  // A matched foreground view may supply a name when the catalog has none.
  const title = isApp(v?.app_id) && displayName(v.app);
  if (title && title !== v.app_id && !Object.hasOwn(context.apps ?? {}, v.app_id))
    context.apps = { ...context.apps, [v.app_id]: title };
  const payload = {
    trajectory: state.trajectory, context, current_view: state.current,
    ...(structured && { observation_version: 1, local_activity: state.activity }),
    progress: state.progress, candidates: options
  };
  if (includeBranches) Object.defineProperty(payload, 'branches', {
    enumerable: true, configurable: true,
    get: () => branchesFor(observation).map(({ key, via, transition, seq }) =>
      ({ key, via, transition, ...(seq != null && { seq }) }))
  });
  payload.memory = memory.records;
  return payload;
}
