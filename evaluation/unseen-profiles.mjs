// Fixed before inference. Counterfactual outcome mechanisms, no model labels.
// Each identity has its own independent goal and page preferences. Reuse the
// same draws across regimes, varying only what explains the next foreground.
import {createHash} from 'node:crypto';
import {source,alternate} from './unseen-cases.mjs';

export const regimes=['mixed','goal','page','return','random','drift'];
export const identities=24;
export const apps=[source,alternate,'sim_dialer','sim_navigation','sim_pay'];
const random=(...parts)=>createHash('sha256').update(JSON.stringify(['split-20261217-v1',...parts]))
  .digest().readUInt32LE(0)/2**32;
const choose=(user,...parts)=>apps[Math.floor(random(user,...parts)*apps.length)];
export const order=(user,item)=>random(user,'order',item.key);

export function outcome(user,regime,item){
  const r=random(user,'driver',item.key);
  const byGoal=choose(user,'goal',item.goal);
  const byPage=choose(user,'layout',item.service,['page','task'].includes(item.split));
  const origin=item.split==='path'?alternate:source;
  const noise=choose(user,'unrelated',item.key);
  if(regime==='mixed')return r<.5?byGoal:r<.75?byPage:r<.9?origin:noise;
  if(r>=.8 || regime==='random')return noise;
  if(regime==='return')return origin;
  if(regime==='page')return byPage;
  if(regime==='drift' && item.split!=='learn')return choose(user,'replaced',item.goal);
  if(regime==='goal'||regime==='drift')return byGoal;
  throw Error('Unknown profile');
}
