// Only stable, typed references can link two visits. Window-local IDs are reused.
const refs=['conversation_ref','order_ref','media_ref','object_ref','name_ref'];
const closed=new Set(['cancel','task_cancelled','task_completed','order_cancelled','order_completed']);
const text=x=>typeof x==='string' && x.trim().length>0;
const foreground=f=>f.context.foreground_app_id;
const action=f=>f.action?.app_id===foreground(f)?f.action:null;
const ends=f=>closed.has(action(f)?.type);
const clean=x=>typeof x==='string'?x.replace(/\s+/g,''):'';

function anchor(frame){
  const a=action(frame);
  const v=frame.current_view?.app_id===foreground(frame)?frame.current_view:null;
  const entries=Object.values(v?.entities??{});
  const entity=entries.length===1?entries[0]:null;
  // A control event describes the page the user left. Prefer a unique current object.
  for(const obj of [entity,a]){
    const kind=refs.find(k=>text(obj?.[k]));
    if(kind)return {kind,value:obj[kind]};
  }
  return null;
}

function visits(prefix){
  const result=[];
  const owners=new Set(prefix.map(f=>f.context.user_ref).filter(text));
  if(owners.size>1)return [];
  for(const f of prefix){
    const app=foreground(f);
    if(!text(app))return [];
    const prev=result.at(-1);
    if(!prev || prev.app!==app)result.push({app,frames:[]});
    result.at(-1).frames.push(f);
  }
  return result;
}

// The returned object describes observations only, never a probability of task resumption.
export function taskContext(prefix){
  const path=visits(prefix);
  if(path.length<2)return null;
  const current=path.pop(),previous=path.at(-1);
  const earlier=path.findLast(v=>v.app===current.app);
  const context={from_app_id:previous.app,entry_seq:current.frames[0].seq,
    source_seq:previous.frames.at(-1).seq,return_state:'first_in_prefix',reference_type:null};
  if(!earlier)return context;
  const before=earlier.frames.at(-1),now=current.frames.at(-1);
  context.previous_visit_seq=before.seq;
  if(ends(before)||current.frames.some(ends))return {...context,return_state:'closed'};
  const left=anchor(before),right=anchor(now);
  if(!left||left.kind!==right?.kind)return {...context,return_state:'unconfirmed'};
  return {...context,reference_type:left.kind,return_state:left.value===right.value?'same_reference':'different_reference'};
}

// A copied place name alone carries no goal. Restrict local resolution to a
// single affirmative request linked through search to the currently open detail.
const goals=[
  {intent:'share_location',operation:'open_share_panel',pattern:/(?:位置|地址|定位).{0,5}(?:发|分享|转).{0,4}群|(?:发|分享|转).{0,4}群.{0,5}(?:位置|地址|定位)/,summary:'可能要把该地点的位置分享回原群聊。'},
  {intent:'check_route',operation:'view_routes',pattern:/查.{0,4}(?:路线|怎么走|怎么去)|规划.{0,3}路线|导航到/,summary:'可能要查看去往该地点的路线。'},
  {intent:'call_store',operation:'call_store',pattern:/打(?:个)?电话|致电|拨打.{0,5}电话/,summary:'可能要致电当前门店。'}
];

export function linkedRequest(ctx){
  const {prefix,v,last,options,payload}=ctx;
  if(!v || last.context.explicit_action || action(last)?.type!=='tap' ||
    action(last).window!==v.window || Object.keys(v.entities).length!==1)return null;
  const [ref,entity]=Object.entries(v.entities)[0];
  if(!text(entity.name_ref)||!text(entity.name)||entity.branch!=null&&!text(entity.branch))return null;
  const place=clean(entity.name)+clean(entity.branch);
  if(clean(action(last).region).replaceAll('·','')!==place)return null;
  const path=visits(prefix);
  if(path.length<2)return null;
  const source=path.at(-2).frames.at(-1),copy=action(source);
  const actions=path.at(-1).frames.filter(f=>f.action);
  const search=actions[0],query=search&&action(search);
  if(actions.length!==2||copy?.type!=='copy'||query?.type!=='submit'||
     copy.name_ref!==entity.name_ref||query.name_ref!==entity.name_ref||
     !text(copy.conversation_ref)||clean(query.region)!==clean(entity.name)||
     ![copy,query,action(last)].every(a=>a.match==='event_source') ||
     !(Date.parse(source.event_at)<Date.parse(search.event_at)&&Date.parse(search.event_at)<Date.parse(last.event_at)))return null;
  const request=clean(copy.region);
  if(!request.replaceAll('·','').includes(place) || request.length>120 ||
     !/(请|麻烦|帮|我要|我想)/.test(request) ||
     /[不没别否或？?]|取消|放弃|已经|改为|改成|然后|再去|先.{1,20}再/.test(request.replaceAll('有没有','')))return null;
  const instruction=request.replaceAll(clean(entity.name)+clean(entity.branch),'').replaceAll(clean(entity.name),'');
  const matches=goals.filter(g=>g.pattern.test(instruction));
  if(matches.length!==1)return null;
  const {intent,operation,summary}=matches[0];
  if(intent==='share_location'&&(!/(回|本|原|这个)群/.test(request) ||
    source.current_view?.app_id!==foreground(source)||!source.current_view?.page?.includes?.('群')))return null;
  const targets=options.filter(o=>o.type==='tap'&&o.entity_ref===ref&&o.operation===operation);
  if(targets.length!==1)return null;
  const key=targets[0].key;
  const share=intent==='share_location';
  const branch=payload.branches.find(b=>b.via===key && (share?
    b.transition==='resume'&&b.seq===source.seq:b.transition==='new'));
  if((share||intent==='check_route')&&!branch)return null;
  return {task:'place_lookup',stage:'details',start:search.seq,entity:ref,
    intent,actions:[key],branch:branch?.key,summary,why:summary,
    evidence:[source.seq,search.seq,last.seq]};
}

export function openSources(prefix){
  // A completed or cancelled flow must not remain a resume candidate.
  const cutoff=prefix.findLastIndex(ends);
  return new Set(prefix.slice(cutoff+1).filter(f=>action(f)).map(f=>f.seq));
}

// The compatibility server reconstructs branches independently. Apply the same
// source check to its snapshots before the contextual ranker consumes them.
export function filterResumes(ctx,raw){
  const removed=new Set();
  for(const t of raw.suspended_tasks??[]){
    if(!t.evidence?.some(seq=>ctx.sources.has(seq)&&seq<ctx.last.seq))removed.add(t.id);
  }
  if(!removed.size)return raw;
  const packet=structuredClone(raw);
  packet.suspended_tasks=packet.suspended_tasks.filter(t=>!removed.has(t.id));
  packet.next_tasks=packet.next_tasks.filter(t=>!removed.has(t.resume_task_id));
  if(removed.has(packet.current_task?.source_task_id))packet.current_task.source_task_id=null;
  return packet;
}

