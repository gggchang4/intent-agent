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

// Post-hoc single annotation of AndroidControl terminal instructions. The order
// is fixed by the tree digest in protocol.md. Coded without per-item predictions.
export const treeObjectives = [
  'check', 'browse', 'share/send', 'share/send', 'check', '-', '-', 'adjust',
  'check', 'search', 'read', 'search', 'send/share', 'listen/play', 'search', 'navigate',
  'search', 'share/send', 'search', 'open', 'browse', 'send/share', 'check/read', 'adjust',
  'search', '-', '-', 'search', 'share/send', 'browse/search', 'search', 'search',
  'send/share', 'transfer/save', '-', 'create', 'browse', 'search', 'edit', 'create',
  'check/search', 'create', 'listen/play', '-', 'open', 'search', 'search', 'create',
  'track', 'edit/adjust', 'adjust', 'search/check', 'search', 'search', 'edit/adjust', 'read/check',
  'check', 'check/search', '-', 'share/send', 'search', '-', 'track', 'adjust',
  '-', 'adjust/edit', 'save', 'search', 'navigate', 'read', 'search', 'share/send',
  'create', 'adjust', 'track', 'share/send', 'edit', '-', 'create', 'edit/adjust'
].map(s => s === '-' ? null : s.split('/'));

// Frozen before any calls on the new public prefixes. These never enter the model payload.
export const auditObjectives = {
  282: ['browse'], 382: ['browse', 'read'], 3792: ['share'], 5636: ['read'],
  6640: ['create'], 7101: ['search'], 10809: ['browse', 'read'], 11935: ['search'], 12015: ['search'],
  62: ['listen', 'play'], 2507: ['search'], 2889: null, 10067: ['search'], 11091: null, 11373: ['search']
};
