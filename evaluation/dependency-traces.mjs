import {prepareInput} from '../demo/observation.mjs';
import {withChoices} from '../demo/destination.mjs';
import {isApp} from '../demo/app-visits.mjs';
export {traces,samples} from './application-traces.mjs';

// Build requests without a trained prior. The online path independently
// constructs its candidates and must match these fingerprints during replay.
export function request(row,screen=false,prefixOnly=false){
  const input=screen?row.input:row.firstInput;
  const ctx=prepareInput(input);
  const seen=new Set(input.map(f=>f.context.foreground_app_id));
  const pool=[...(prefixOnly?seen:row.installedApps)].filter(isApp).map(app_id=>({app_id}));
  return withChoices({...ctx,foregroundState:{pool}},row.profiles);
}
