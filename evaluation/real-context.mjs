import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {applicationIndices,partition,streams} from './real-sequence.mjs';
import {extract,genericView,digest} from './real-controls.mjs';

const iso=t=>new Date(t).toISOString();
const namesFile=new URL('./cache/real-names.json',import.meta.url);
const aliases=existsSync(namesFile)?JSON.parse(readFileSync(namesFile,'utf8')):{};
const clean=(value,n=96)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,n):'';
const unique=a=>[...new Set(a.filter(Boolean))];
const flag=(n,k,b)=>n.attributes?.[k]==='true'||(n.attributes?.[k]==null&&!!(n._omitted&(1<<b)));

// No access to off-screen windows or to labels from subsequent snapshots.
export function screen(tree,bundle){
  const labels=extract(tree,bundle);
  if(labels===null)return null;
  const root=tree.find(n=>n.attributes?.focused==='true');
  const text=[],ids=[],buttons=[],selected=[];
  function walk(n,protectedField=false){
    const a=n.attributes??{};
    if(!flag(n,'visible',0)||Number(a.opacity)===0)return [];
    const hide=protectedField||/password|验证码|密码|one.time.code/i.test([a.id,a.hint,a.type,a.text,a.description].join(' '));
    const words=hide?[]:unique([a.text,a.description,a.hint,a.originalText].map(s=>clean(s))
      .filter(s=>!/(?:\b\d{4,8}\b|bearer\s|https?:\/\/|sk-[\w-]{12,})/i.test(s)));
    const id=clean(a.id,64);
    text.push(...words);
    if(!hide&&/[a-zA-Z]{2}/.test(id)&&/^[a-zA-Z_./:-][\w./:-]*$/.test(id))ids.push(id);
    const parts=[...words];
    for(const child of n.children??[])parts.push(...walk(child,hide));
    const caption=unique(parts).slice(0,3).join(' · ').slice(0,64);
    if(a.selected==='true'||a.checked==='true')selected.push(caption);
    if(a.clickable==='true'&&flag(n,'enabled',1)&&!hide)buttons.push(caption);
    return parts.slice(0,3);
  }
  walk(root);
  const page=[clean(root.attributes.abilityName),clean(root.attributes.pagePath)].filter(Boolean).join(' / ');
  return {labels,page,text:unique(text).slice(0,48),ids:unique(ids).slice(0,24),
    buttons:unique(buttons).slice(0,12),selected:unique(selected).slice(0,6)};
}

const read=(dir,filename)=>readFileSync(join(dir,filename),'utf8').replace(/^\uFEFF/,'');
const lines=(dir,file)=>read(dir,file+'.jsonl').trim().split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
function findView(views,reverse=false){
  for(const v of reverse?views.toReversed():views){
    const ui=screen(JSON.parse(readFileSync(v.file,'utf8')),v.bundle);
    if(ui)return {...ui,at:v.at};
  }
  return null;
}
export function deviceContext(touchLog,contextLog,uptime){
  assert.ok(Number.isSafeInteger(uptime));
  const touches=touchLog.filter(t=>t.has_touch&&Number.isSafeInteger(t.start_elapsed_ms)&&
    Number.isSafeInteger(t.end_elapsed_ms)&&t.start_elapsed_ms<=t.end_elapsed_ms);
  const sources=[];
  for(const row of contextLog){
    for(const key of ['avsession','camera','telephony','battery']){
      const entry=row.sources?.[key],d=entry?.data;
      if(!d||!Number.isSafeInteger(entry.end_uptime_ms))continue;
      const value=key==='avsession'?d.sessions?.map(x=>x.bundle).filter(Boolean).slice(0,4):
        key==='camera'?d.clients?.map(x=>x.bundle).filter(Boolean).slice(0,4):
        key==='telephony'?d.HasCall:d.capacity;
      if(value!==undefined)sources.push({key,value,at:entry.end_uptime_ms-uptime});
    }
  }
  sources.sort((a,b)=>a.at-b.at);
  return (from,to)=>{
    const operations={};
    for(const w of touches){
      if(w.end_elapsed_ms>to||w.start_elapsed_ms<Math.max(from,to-30000))continue;
      for(const op of w.touch_types??[])operations[op]=(operations[op]??0)+1;
    }
    const state={};
    for(const s of sources){
      if(s.at>to)break;
      if(s.at>to-30000)state[s.key]=s.value;
    }
    return {touch_windows_last_30s_in_app:operations,recent_device_state:state};
  };
}

function enrich(block,dir,anchor){
  const status=JSON.parse(read(dir,'session.json')).phone_status;
  const start=Number(status.start_epoch_ms),uptime=Number(status.start_uptime_ms);
  assert.ok(Number.isSafeInteger(start)&&start>0);
  const real=start>=Date.UTC(2010,0,1);
  const state=deviceContext(lines(dir,'touch_windows'),lines(dir,'context_samples'),uptime);
  // Keep the original ranking aliases even for visits with no captured layout.
  const foreground=lines(dir,'foreground_samples').filter(f=>f.state==='app');
  const at=new Map(foreground.map(f=>[f.elapsed_ms,f.bundle]));
  for(const session of block.sessions)for(const v of session){
    const bundle=v.app==='home'?'桌面':at.get(v.t-anchor);
    assert.ok(bundle);
    v.bundle=Object.hasOwn(aliases,bundle)?aliases[bundle]+' ('+bundle+')':bundle;
    v.offset=start-anchor;
    v.real=real;
    v.ui=findView(v.views);
    v.previous=findView(v.views,true);
    if(v.ui)v.device=state(v.t-anchor,v.ui.at-anchor);
    delete v.views;
  }
}
export const contextPeople=root=>streams(root,{onRecording:enrich});
function brief(ui){
  return ui?[ui.page,...ui.selected,...ui.text.slice(0,6),...ui.labels].filter(Boolean).join(' · ').slice(0,144):'';
}
function view(v,now){
  const ui=now?v.ui:v.previous;
  if(!ui)return null;
  const result=genericView(now?ui.labels:[],v.app);
  result.app=v.bundle;
  result.page=now?(ui.page||ui.labels.join(' · ')||v.bundle):brief(ui);
  if(now){
    for(const [i,label] of ui.buttons.entries()){
      if(!ui.labels.includes(label))result.targets['b'+i]={label,actions:['tap']};
    }
    const fields=[['可见文字',ui.text.join(' | ').slice(0,1200)],['控件语义',ui.ids.join(' | ').slice(0,500)],
      ['选中',ui.selected.join(' | ')]];
    for(const [type,text] of fields)if(text)result.entities['e'+Object.keys(result.entities).length]={type,text};
  }
  return result;
}

export function historyEntry(session){
  return session.slice(-12).map(v=>[v.bundle,brief(v.previous).slice(0,72)]);
}

export function richPrefix(user,session,visits,j,history){
  const visible=visits.slice(Math.max(0,j-31),j+1);
  const frames=visible.map((v,i)=>{
    const now=i===visible.length-1;
    const ui=now?v.ui:v.previous;
    if(!now&&ui)assert.ok(ui.at<visible[i+1].t);
    return {schema_version:1,session,seq:i+1,revision:0,kind:'state_change',action:null,
      event_at:iso(v.t),available_at:iso(ui?.at??v.t),system_actions:['back','switch_app'],
      context:{user_ref:user,foreground_app_id:v.app},current_view:view(v,now)};
  });
  const last=frames.at(-1),v=visible.at(-1);
  const map=Object.fromEntries(visible.map(f=>[f.app,f.bundle]));
  last.context={...last.context,apps:map,clock:v.real?'UTC, local UTC+08:00':'日期和时刻被重置，仅时间差有效',
    ...v.device,previous_completed_sessions:history.slice(-4)};
  return frames;
}

// The model sees the recorded clocks. The replay engine keeps the previous monotonic
// timeline for history expiry, model receipts and the paired V7 comparison.
export function requestFrames(frames,v){
  return frames.map(({context,...f})=>{
    const {user_ref,...rest}=context;
    return {...f,session:'replay',event_at:iso(Date.parse(f.event_at)+v.offset),
      available_at:iso(Date.parse(f.available_at)+v.offset),context:rest};
  });
}

export function* requests(people){
  for(const {user,blocks} of people){
    const history=[],cut=partition(blocks).cut;
    for(const [k,visits] of blocks.flatMap(b=>b.sessions).entries()){
      // This auxiliary replay models only paths with a known source.
      for(const j of applicationIndices(visits).slice(1,-1)){
        const v=visits[j];
        if(!v.ui)continue;
        const frames=richPrefix(user,user+'-'+k,visits,j,history);
        const input=requestFrames(frames,v);
        yield {key:digest(input),input,learning:k<cut};
      }
      if(k<cut)history.push(historyEntry(visits));
    }
  }
}
