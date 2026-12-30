// Only the final renderer inserts frame delimiters. Lists stay arrays until selected.
const escape = text => JSON.stringify(text).slice(1, -1)
  .replace(/[「」【】\[\]#→｜\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
export const quote = text => '「' + escape(text) + '」';
export const list = values => '「' + values.map(escape).join('｜') + '」';

const length = text => Array.from(text).length;
export const key = text => text.normalize('NFC').trim();
export const useful = text => typeof text === 'string' && text.trim().length > 0 && !text.includes('〔隐去〕');
export const hasLetters = text => useful(text) && /[\p{L}\p{M}]/u.test(text);

export function clip(text, limit) {
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit - 1).join('') + '…';
}

// Score only the excerpt. The action, field values, states and deletions are fixed.
function priority(text, index, seen) {
  const size = length(text);
  const lengthBonus = size < 5 ? 0 : size <= 48 ? 5 : 3;
  return (seen.has(key(text)) ? 35 : 0) + (index < 2 ? 8 : 0) +
    (hasLetters(text) ? 6 : 0) + lengthBonus - (useful(text) ? 0 : 20) - index / 10;
}

function select(values, seen, limit, remaining) {
  const ranked = values.map((text, index) => ({ text, index, score: priority(text, index, seen) }));
  ranked.sort((a, b) => b.score - a.score);

  const picks = [];
  for (const item of ranked) {
    if (picks.length >= limit || remaining < 4) break;
    if (remaining < 14 && length(item.text) > remaining) continue;
    const text = clip(item.text, Math.min(remaining, 48));
    picks.push({ index: item.index, text });
    remaining -= length(text) + 1;
  }
  // Re-establish reading order, including repeated labels.
  return picks.sort((a, b) => a.index - b.index);
}


// The first sample is also used to decide whether a complete screen can
// become an anchor. Never shorten such a screen after that decision.
export function excerpt(sample, kind, complete, seen) {
  const { values, total } = sample;
  const budget = kind === 'swipe' ? 88 : kind === 'state_change' ? 96 : 124;
  const limit = kind === 'swipe' ? 5 : 7;
  let chosen = values;
  if (!complete && (values.length > limit || length(list(values)) - 2 > budget)) {
    const picks = select(values, seen, limit, budget);
    if (picks.length) chosen = picks.map(item => item.text);
  }
  const text = list(chosen) + (total > chosen.length ? '等' + total + '项' : '');
  return { text, chosen };
}
