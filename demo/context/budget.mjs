import { visibleActivity } from '../observation/activity.mjs';

// A separate provider budget, not the HTTP body limit and not a token estimate.
// Drop only historical page detail. Never truncate an action, a current view or a quoted input.
export const userBudgetBytes = 48000;
export function fitUserMessage(input, limit = userBudgetBytes) {
  const bytes = () => Buffer.byteLength(JSON.stringify(input));
  if (bytes() <= limit) return true;
  // Optional model hypotheses never displace observations or survive cropping.
  if (input.previous_goal) {
    delete input.previous_goal;
    if (bytes() <= limit) return true;
  }
  const omitted = (input.omitted_history_views = []);
  const history = input.trajectory.slice(0, -1);
  for (const row of history) {
    const view = row.after;
    if (!view.items && !view.texts && !view.states && !view.same_summary_as) continue;
    const { items, texts, repeated, states, same_summary_as, ...kept } = view;
    row.after = { ...kept, omitted: true };
    omitted.push(row.event.seq);
    for (const follow of history) {
      if (follow.after.same_summary_as === row.event.seq) {
        delete follow.after.same_summary_as;
        follow.after.omitted = true;
        omitted.push(follow.event.seq);
      }
    }
    input.local_activity = visibleActivity(input.local_activity, input.trajectory, omitted);
    const delta = input.trajectory.at(-1).delta;
    if (view.items && delta) {
      // Node references to the omitted side must not dangle.
      const counts = { ...delta };
      for (const [from, to] of [
        ['lost_text_at', 'text_nodes_lost'],
        ['lost_state_at', 'state_nodes_lost']
      ]) {
        if (delta[from]) {
          counts[to] = delta[from].length;
          delete counts[from];
        }
      }
      input.trajectory.at(-1).delta = counts;
    }
    if (bytes() <= limit) return true;
  }
  return false;
}
