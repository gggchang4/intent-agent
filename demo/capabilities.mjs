import { verbs } from './vocabulary.mjs';

// Boundary between provider operations and reusable behavior categories.
// Providers can describe a new tap with a known behavior instead of adding an app rule.
const ops = {
  search: 'search',
  suggestion: 'search',
  nearby_search: 'search',
  filter: 'filter',
  open_video: 'open_media',
  open_place: 'browse',
  view_routes: 'plan_route',
  route_option: 'mode',
  tab: 'tab',
  digit: 'input',
  decimal: 'input',
  operator: 'calculate',
  evaluate: 'calculate',
  open_share_panel: 'share',
  open_conversation: 'communicate',
  call_store: 'communicate',
  submit_order: 'checkout',
  select_address: 'checkout',
  edit_address: 'checkout',
  fullscreen: 'playback',
  enter_fullscreen: 'playback',
  skip_intro: 'playback',
  play: 'playback',
  pause: 'playback',
  start_playback: 'playback',
  show_player_controls: 'playback',
  cast: 'playback',
  change_speed: 'playback',
  send_message: 'communicate',
  compose: 'input',
  choose_emoji: 'input',
  quote_message: 'communicate',
  forward: 'share',
  attach_image: 'input',
  join_conference: 'meeting',
  open_meeting_details: 'browse',
  view_tracking: 'tracking',
  open_shipments: 'tracking',
  search_shipments: 'search',
  edit_remark: 'input',
  select_coupon: 'checkout',
  edit_delivery_time: 'checkout',
  invoice_settings: 'checkout',
  save_invoice: 'checkout'
};

const controlBehaviors = new Set([...Object.values(ops), 'exit', 'switch_app', 'scroll', 'other']);
export const isControlBehavior = value => controlBehaviors.has(value);

export function category(a) {
  if (!a) return null;
  if (a.type === 'back') return 'exit';
  if (a.type === 'switch_app') return 'switch_app';
  if (['edit', 'input', 'type'].includes(a.type)) return 'input';
  if (a.type === 'swipe') return 'scroll';
  if (Object.hasOwn(ops, a.operation)) return ops[a.operation];
  return isControlBehavior(a.behavior) ? a.behavior : 'other';
}

// Providers can expose the same operation under a different key.
export function requestedVerb(choice) {
  if (verbs.has(choice.operation) && choice.operation !== 'other') return choice.operation;
  if (category(choice) === 'share') return 'share';
  if (category(choice) === 'plan_route') return 'navigate';
  if (choice.operation === 'call_store') return 'call';
  return null;
}

export const foreground = frame => frame.context.foreground_app_id;
export const activeAction = frame => (frame.action?.app_id === foreground(frame) ? frame.action : null);
