// Keep the online observation independent of labels and post-event annotations.
export const observe = ({app, t, s}) => ({app, t, s});

export function validObservation(o) {
  return typeof o?.app === 'string' && o.app.trim().length > 0 &&
    Number.isSafeInteger(o.t) && (typeof o.s === 'string' || Number.isFinite(o.s));
}

// Reserved log states and the actual HarmonyOS desktop used by the bridge.
const homes=new Set(['home','com.ohos.sceneboard']);
const overlays=new Set(['system','system_overlay','overlay']);
const boundaries=new Set(['locked','screen_off','unknown','unavailable','session_end']);
const bridgeMs=5000;

export function isApp(id){
  if(typeof id!=='string')return false;
  id=id.trim();
  // Legacy collectors used this sentinel for a readable tree with no confirmed package.
  return !!id && id !== 'unresolved.app' && !homes.has(id) && !overlays.has(id) && !boundaries.has(id);
}

// End a run of system overlays at the first non-overlay event. A change
// of overlay type cannot reset its duration. Desktop time is unbounded.
function sessionBoundary(){
  let session,overlayAt;
  return (app,s,t)=>{
    const split=s!==session || boundaries.has(app) || t-overlayAt>bridgeMs;
    session=s;
    if(!overlays.has(app))overlayAt=undefined;
    else if(split||overlayAt===undefined)overlayAt=t;
    return split;
  };
}

// Validate *every* observation, including boundaries. Each user has one
// monotone clock. No future event is needed to open a visit or score it.
export function openingClock(){
  const boundary=sessionBoundary();
  let previous, start, segment=0;
  return event=>{
    if(!validObservation(event))throw Error('Invalid app observation');
    const {s,t}=event;
    const app=event.app.trim();
    if(t<previous?.t || t===previous?.t && (s!==previous.s || app!==previous.app))
      throw Error('Unordered app observations');
    if(boundary(app,s,t)||app==='unresolved.app')start=undefined;
    previous={app,s,t};
    if(!isApp(app) || start?.app===app)return null;
    if(!start)segment++;
    const from=start?.app??null,gap=start?t-start.t:0;
    start=previous;
    return {from,gap,segment};
  };
}

export function* appVisits(events){
  const opening=openingClock();
  for(const event of events){
    const visit=opening(event);
    if(visit)yield {app:event.app.trim(),t:event.t,s:visit.segment};
  }
}

// Keep the raw desktop and short overlays in the model's visible trajectory.
// A lock or prolonged system screen can end a session even if its id is reused.
export function currentSession(prefix){
  const boundary=sessionBoundary();
  let first=0;
  for(const [i,f] of prefix.entries()){
    const app=f.context.foreground_app_id;
    if(boundary(typeof app==='string'?app.trim():app,f.session,Date.parse(f.event_at)))first=i;
  }
  return first?prefix.slice(first):prefix;
}

// One opening per app visit, including its original entry time. Keep the
// actual app frames for task references without treating the desktop as a source.
export function appPrefix(prefix){
  const visits=[],opening=openingClock();
  if(!isApp(prefix.at(-1)?.context.foreground_app_id))return visits;
  // Unknown identity cuts the app path without erasing visible evidence for recognition.
  const gap=prefix.findLastIndex(f=>f.context.foreground_app_id==null ||
    f.context.foreground_app_id?.trim?.()==='unresolved.app');
  for(const f of prefix.slice(gap+1)){
    const event={app:f.context.foreground_app_id,t:Date.parse(f.event_at),s:f.session};
    let visit;
    try{visit=opening(event);}catch{return [];}
    if(!isApp(event.app))continue;
    if(visit){
      if(visit.from===null)visits.length=0;
      visits.push({...event,frames:[]});
    }
    visits.at(-1).frames.push(f);
  }
  return visits;
}
