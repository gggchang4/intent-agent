import {appPrefix} from '../../observation/visits.mjs';
import {withChoices} from './destination.mjs';

// earlier has already passed V8's owner, opt-out, availability and visit filters.
// Its numeric s identifies segments, including lock boundaries within a session.
export function withPrior(ctx,profiles){
  const payload=withChoices(ctx,profiles);
  const {pool=[],earlier=[]}=ctx.foregroundState??{};
  const visits=appPrefix(ctx.prefix);
  const current=visits.at(-1)?.app.trim()??null;
  const previous=visits.at(-2)?.app.trim()??null;
  const prior={current,previous,departures:0,path_departures:previous===null?null:0,
    returns:0,return_trials:0};
  const counts=new Map(pool.map(({app_id,score})=>[app_id,{
    p0:Number(score.toPrecision(4)),visits:0,moves:0,paths:previous===null?null:0,last:null
  }]));

  for(const [i,{app,s}] of earlier.entries()){
    const row=counts.get(app);
    if(row){row.visits++;row.last=i;}
    const b=earlier[i-1],a=earlier[i-2];
    if(b?.s!==s||b.app!==current)continue;
    // Totals include historical exits to apps no longer in the catalog.
    prior.departures++;
    if(row)row.moves++;
    if(a?.s!==s)continue;
    prior.return_trials++;
    if(a.app===app)prior.returns++;
    if(a.app===previous){
      prior.path_departures++;
      if(row)row.paths++;
    }
  }
  // Recency uses all visible openings. The live prefix never adds historical votes.
  for(const [i,{app}] of visits.entries()){
    const row=counts.get(app.trim());
    if(row)row.last=earlier.length+i;
  }
  const now=earlier.length+visits.length-1;
  const app_choices=payload.app_choices.map(choice=>{
    const row=counts.get(choice.id);
    return {...choice,stats:[row.p0,row.visits,row.moves,row.paths,row.last===null?null:now-row.last]};
  });
  const {previous_completed_sessions,...context}=payload.context??{};
  return {...payload,context,app_choices,app_prior:prior,destination_mode:'llm_final'};
}
