// Local replay only. No receipt, future visit, outcome, user text or app bundle
// is included in these extra observations.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {uiSignals} from '../demo/ui-signals.mjs';
import {streams} from './real-sequence.mjs';

const present=o=>Object.keys(o).length>0;
const unique=a=>[...new Set(a.filter(Boolean))];
const read=file=>readFileSync(file,'utf8').replace(/^\uFEFF/,'');
const lines=(dir,name)=>read(join(dir,name+'.jsonl')).split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s));

function recording(block,dir,anchor){
  const uptime=Number(JSON.parse(read(join(dir,'session.json'))).phone_status.start_uptime_ms);
  const touch=[];
  for(const w of lines(dir,'touch_windows')){
    const {start_elapsed_ms:start,end_elapsed_ms:end}=w;
    if(!w.has_touch||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end)continue;
    const types=unique(w.touch_types??[]).filter(t=>['click','longClick','swipe','unknown'].includes(t));
    touch.push({start:anchor+start,end:anchor+end,types});
  }
  const states=[];
  for(const row of lines(dir,'context_samples')){
    const {device_uptime_ms:at,cycle_span_ms:span}=row;
    if(![at,span,uptime].every(Number.isSafeInteger)||span<0)continue;
    const state={};
    for(const key of ['avsession','camera','telephony']){
      const source=row.sources?.[key],d=source?.data;
      if(!d||source.returncode!==0||!(source.start_uptime_ms>=at&&source.end_uptime_ms>=source.start_uptime_ms&&
        source.end_uptime_ms<=at+span))continue;
      if(key==='avsession'&&Array.isArray(d.sessions))state.mediaSession=d.sessions.length>0;
      if(key==='camera'&&Array.isArray(d.clients))state.camera=d.clients.length>0;
      if(key==='telephony'&&[0,1,true,false].includes(d.HasCall))state.call=!!d.HasCall;
    }
    // Even when one service reports early, wait for the entire sampling cycle.
    if(present(state))states.push({start:anchor+at-uptime,end:anchor+at+span-uptime,state});
  }
  states.sort((a,b)=>a.end-b.end);
  block.recent=(sessionStart,entry,cut)=>{
    const since=Math.max(sessionStart,cut-30000);
    const prior={},current={},device={};
    for(const w of touch){
      if(w.start<since||w.end>cut)continue;
      const counts=w.end<entry?prior:w.start>=entry?current:null;
      if(counts)for(const type of w.types)counts[type]=(counts[type]??0)+1;
    }
    for(const s of states)if(s.start>=since&&s.end<=cut)Object.assign(device,s.state);
    const touch30s={...(present(prior)&&{prior}),...(present(current)&&{current})};
    return {...(present(touch30s)&&{touch30s}),...(present(device)&&{device})};
  };
}

function brief({regions=[],weakId}){
  const visible=unique(regions.flatMap(r=>[r.title,...r.selected??[],...r.tap??[],...r.text??[]])).slice(0,7);
  return {...(visible.length&&{visible}),...(weakId&&{weakId:weakId.slice(0,3)})};
}

// Keep just one earlier distinct screen from the same source application.
function sourcePage(visits,j,load){
  const before=visits.slice(0,j).filter(v=>v.app!=='home');
  if(!before.length)return;
  const app=before.at(-1).app,source={app};
  let budget=12;
  for(const v of before.reverse()){
    if(v.app!==app)break;
    for(let k=v.views.length-1;k>=0&&budget>0;k--){
      const view=v.views[k];
      if(view.at>=visits[j].t)continue;
      budget--;
      const info=load(view);
      if(!info)continue;
      const b=brief(info);
      if(!source.last)source.last=b;
      else if(present(b)&&JSON.stringify(b)!==JSON.stringify(source.last)){
        source.earlier=b;
        return source;
      }
    }
  }
  return source;
}

export function buildSignals(root,rows){
  const sessions=new Map(),cache=new WeakMap();
  for(const {user,blocks} of streams(root,{onRecording:recording})){
    let i=0;
    for(const {sessions:parts,recent} of blocks)for(const visits of parts)
      sessions.set(user+'-'+i++,{user,visits,recent});
  }
  function load(view){
    if(!cache.has(view)){
      try{cache.set(view,uiSignals(JSON.parse(read(view.file)),view.bundle));}
      catch{throw Error('Could not decode local UI snapshot');}
    }
    return cache.get(view);
  }
  return rows.map(({session,user,app,firstT,t,firstFrames,frames})=>{
    const group=sessions.get(session);
    const j=group?.visits.findIndex(v=>v.t===firstT&&v.app===app);
    if(group?.user!==user||!(j>=0))throw Error('Unknown recording or app visit');
    const {visits,recent}=group,visit=visits[j];
    const source=sourcePage(visits,j,load);
    function at(prefix,cut){
      const last=prefix.at(-1);
      if(!last||last.context.foreground_app_id!==app||Date.parse(last.event_at)!==firstT||
        Date.parse(last.available_at)!==cut||cut<firstT||!prefix.every(f=>f.session===session&&
          f.context.user_ref===user&&Date.parse(f.available_at)<=cut))throw Error('Mismatched prefix or cutoff');
      const result={...(source&&{source}),...recent(visits[0].t,firstT,cut)};
      if(last.current_view){
        const ui=visit.views.find(v=>v.at===cut);
        const current=ui&&load(ui);
        if(!current||last.current_view.app_id!==app)throw Error('No matching focused screen');
        result.current=current;
      }
      return result;
    }
    return {entry:at(firstFrames,firstT),view:at(frames,t)};
  });
}
