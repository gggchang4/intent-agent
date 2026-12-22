// Exploratory, manually coded BEFORE reading predictions. Secondary to the motor test.
// Aligned by index with the frozen public digest in protocol.md. Accept up to two terminal
// verbs for explicitly stated task outcomes. A dash means the terminal instruction lacks
// an unambiguous projection (including cart-only, filtering, implicit follow and mixed goals).
export const objectives = [
  '-', 'create/edit', 'create', '-', '-', 'check', 'create', 'purchase',
  '-', '-', '-', '-', '-', '-', '-', '-',
  'listen/play', 'transfer', 'navigate', 'create', 'share/send', 'save/interact', 'send/share', 'purchase',
  '-', 'listen/play', 'open/read', '-', 'check/read', 'save', 'select', 'purchase',
  'share/send', 'read', 'check/read', 'read', 'interact', 'create/save', 'adjust', 'listen/play',
  'share/send', 'check', '-', 'check/read', 'read', 'select', '-', 'check',
  '-', 'open/read', 'open/read', 'open/read', 'share/send', 'purchase', 'adjust', 'interact',
  'listen/play', 'listen/play', 'save/interact', 'purchase', 'send/share', 'read', '-', '-'
].map(s => s === '-' ? null : s.split('/'));
