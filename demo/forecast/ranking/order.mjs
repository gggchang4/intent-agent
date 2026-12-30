import {isApp} from '../../observation/visits.mjs';

// Only the model chooses membership and order. Fixed ordinal weights preserve
// that order for Agent 2 without inventing calibrated probabilities.
function validate(order,pool,current){
  if(order==null||Array.isArray(order)&&order.length===0)return 'abstained';
  if(!Array.isArray(order))return 'malformed';
  if(order.length!==Math.min(3,pool.length))return 'invalid_count';
  if(new Set(order).size!==order.length)return 'duplicate';
  const allowed=new Set(pool.map(c=>c.app_id));
  if(!order.every(id=>allowed.has(id)&&isApp(id)&&id.trim()!==current.trim()))return 'invalid_candidate';
  return 'valid';
}

export function ordinalForecast(forecast, order) {
  const total=order.length*(order.length+1)/2;
  const destinations=order.map((app_id,i)=>({app_id,rank_weight:(order.length-i)/total}));
  return {...forecast, destinations, rank_source:'model', weight_kind:'ordinal'};
}

export function applyFinalOrder(output,state,answer,failure){
  const prior=state?.forecast.destinations??[];
  const count=state?.pool.length??0;
  const reason=count<2?'no_choice':failure??validate(answer?.order,state.pool,state.forecast.current_app_id);
  const source=!count?'none':count===1?'single':reason==='valid'?'model':'fallback';
  const ranking={mode:'llm_final',source,reason,prior};
  if(!count)return ranking;
  output.foreground_forecast=source==='model' ? ordinalForecast(state.forecast,answer.order)
    : {...state.forecast,rank_source:source,weight_kind:'statistical'};
  return ranking;
}
