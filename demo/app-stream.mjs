export {openingClock} from './app-visits.mjs';

// A non-app cutoff (e.g. the desktop) has no independent forecast.
export function mapStream(stream,project){
  const map=value=>value===null?null:project(value);
  return {
    advance:input=>map(stream.advance(input)),
    prime:events=>map(stream.prime(events))
  };
}

export const compareDestinations=(a,b)=>b.score-a.score||a.app_id.localeCompare(b.app_id);
