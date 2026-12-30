import { suppressText } from '../../observation/public.mjs';
import { screen, gesture } from './screen.mjs';
import { change } from './change.mjs';
import { ownerCue } from './owner.mjs';
import { clip, hasLetters, key, list, quote, useful } from './text.mjs';

const navigation = new Set(['home', 'recents', 'switch_app', 'back']);
const frameId = seq => '[' + String(seq).padStart(2, '0') + ']';
const sameWindow = (a, b) => a.app_id === b.app_id && a.kind === b.kind && a.window === b.window;

function linkable(text, minimum) {
  return hasLetters(text) && Array.from(text).length <= 160 &&
    (text.match(/[\p{L}\p{N}]/gu) ?? []).length >= minimum &&
    !text.endsWith('…') && !text.endsWith('...');
}

function matchesPreviousField(words, prior) {
  const fields = words.filter(word => word.field);
  if (!prior || fields.length !== 1 || !linkable(fields[0].text, 3)) return false;
  const value = fields[0].key;
  if (!prior.displayed.has(value)) return false;
  const matches = prior.wordsOnScreen.filter(word => !word.hint && word.key === value);
  return matches.length === 1 && !matches[0].field;
}

function connections(row, words, prior, seen) {
  const echoes = [];
  if (matchesPreviousField(words, prior)) echoes.push('框内值与上屏可见项同文');

  // Prefer the most recent occurrence, breaking ties by length then display order.
  let best;
  for (const word of words) {
    if (word.hint || !useful(word.text)) continue;
    const found = seen.get(word.key);
    if (!found || found.seq >= row.seq || found.seq === prior?.seq) continue;
    if (prior?.wordsOnScreen.some(w => !w.hint && w.key === word.key)) continue;
    if (!best || found.seq > best.seq || (found.seq === best.seq && found.length > best.length)) {
      best = found;
    }
  }
  if (best) echoes.push('再次显示与' + frameId(best.seq) + best.role + '同文的' + quote(clip(best.text, 40)));
  return echoes;
}

function remember(seen, row, words, mentioned, displayed) {
  function record(text, role, minimum) {
    if (!linkable(text, minimum)) return;
    seen.set(key(text), { text, seq: row.seq, role, length: Array.from(text).length });
  }
  if (row.input) record(row.input, '输入', 2);
  if (row.direct) record(row.direct, '候选标签', 5);
  for (const word of words) {
    if (!mentioned.has(word.text)) continue;
    displayed.add(word.key);
    if (word.field) record(word.text, '输入框', 3);
  }
}

function gestureCue(previous, event, motion, mentioned) {
  if (!previous || previous.empty || !event.point || !['tap', 'long_press'].includes(event.kind)) return '';
  const cue = ownerCue(previous.surface, event, motion);
  if (!cue) return '';
  const labels = cue.labels.filter(text => useful(text) && previous.captions.has(text) && !mentioned.has(text))
    .slice(0, 3).map(text => clip(text, 42));
  if (!labels.length) return '';
  if (labels.length === 1) mentioned.add(labels[0]);
  return cue.kind + list(labels) + (cue.state ? '（' + cue.state + '）' : '');
}

function protectedScreen(surface, before, omitted, withheld) {
  const { frame, ui, records } = surface;
  const sensitive = suppressText(frame, before?.ui.app_id);
  const value = frame.action?.region;
  if (sensitive && typeof value === 'string' && value.trim()) withheld.add(value);
  if (sensitive || omitted) return true;
  for (const text of withheld) {
    if (ui.title?.includes(text) || frame.current_view.page?.includes(text) ||
        records.some(node => node.words.some(word => word.includes(text)))) return true;
  }
  return false;
}

// Resolve each event against the matching observation and its predecessor.
// Text memory and the protected screen filter belong to this prediction.
export function trace(surfaces, trajectory, omitted) {
  const seen = new Map();
  const withheld = new Set();
  let previous = null;
  let anchor = null;
  let readable = null;

  return trajectory.map((step, index) => {
    const surface = surfaces[index];
    if (surface.frame.seq !== step.event.seq) throw new TypeError('观测帧与事件不匹配');
    const before = step.before != null && surfaces[index - 1]?.frame.seq === step.before
      ? surfaces[index - 1] : null;
    const { event } = step;
    const { seq, kind } = event;
    const gap = Boolean(step.discontinuity || step.delta?.content === 'gap');
    const hidden = protectedScreen(surface, before, step.after?.omitted || omitted?.has(seq), withheld);
    const linked = before && !hidden && !gap && !previous.hidden && step.before === previous.seq;
    const prior = linked && previous.surface ? previous : null;
    const current = screen(surface, hidden);
    const motion = gesture(event, prior, surface, hidden, gap ? null : before);
    const row = { seq, kind, gap, protected: hidden, ...motion };
    const mentioned = new Set(motion.mentioned);
    const cue = gestureCue(prior, event, row, mentioned);
    const action = cue ? motion.action + '，' + cue : motion.action;

    // A real click may switch windows. Keep its source but reset text memory.
    // An empty tree breaks the visual diff, but a linked series of such
    // frames can still point back to the last readable screen in this window.
    const reset = !linked || !sameWindow(before.ui, surface.ui) || navigation.has(kind);
    if (reset) {
      seen.clear();
      readable = null;
    }
    const words = current.empty ? [] : current.tokens.map(word => ({ ...word, key: key(word.text) }));
    const hasText = words.some(word => useful(word.text) && /[\p{L}\p{N}]/u.test(word.text));
    const priorDetail = !hidden && !hasText ? readable : null;
    if (hasText) readable = { seq, detail: current.detail };

    const displayed = new Set();
    const delta = change(prior, current, step, anchor, reset || !prior, seen, mentioned, displayed);
    anchor = delta.anchor;
    const echoes = connections(row, words, reset ? null : previous, seen);
    const effect = [delta.effect, ...echoes].join('，');
    const line = [frameId(seq), gap && '观测断点', action, '→', effect].filter(Boolean).join(' ');

    if (current.empty || current.unavailable) seen.clear();
    else remember(seen, row, words, mentioned, displayed);
    previous = { ...current, seq, hidden, wordsOnScreen: words, displayed };
    return { seq, line, gap, protected: hidden, current: current.detail, priorDetail };
  });
}
