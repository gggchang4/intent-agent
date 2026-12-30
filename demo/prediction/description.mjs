import { displayText } from '../delivery/display-text.mjs';

// Only an actual event or independently bound user reading can withdraw a
// purpose. Model-supplied conflicts and support grades have no such authority.
function revoked(ctx) {
  if (ctx.events.at(-1)?.change === 'closed') return true;
  // A later explicit goal ends the abstention even for a different object.
  // The original object's veto remains in the control layer.
  const readings = ctx.directives ?? [];
  const latest = readings.findLast(d => d.state === 'affirm');
  return readings.some(d => (d.state === 'deny' || d.state === 'withdraw') &&
    (!latest || d.seq >= latest.seq));
}

// Read the current reply once, before parsing optional control metadata.
// Only privacy-checked strings can enter the short-lived hypothesis bank.
export function readDescriptions(ctx, p) {
  const scene = displayText(p.scene_description);
  const withdrawn = revoked(ctx);
  const goals = new Set();
  function read(row) {
    const description = withdrawn ? null : displayText(typeof row === 'string' ? row : row?.description);
    if (description) goals.add(description);
    return row && typeof row === 'object' ? { ...row, description } : row;
  }
  let intents = Array.isArray(p.intents) ? p.intents.map(read) : read(p.intents);
  // Joining fragments can expose a credential split across two rows.
  if (goals.size > 1 && !displayText([...goals].join('\n'))) {
    goals.clear();
    intents = intents.map(row => row && typeof row === 'object' ? { ...row, description: null } : null);
  }
  const proposal = { ...p };
  delete proposal.scene_description;
  if (Object.hasOwn(p, 'intents')) proposal.intents = intents;
  return { proposal, text: { scene, goals: [...goals] } };
}
