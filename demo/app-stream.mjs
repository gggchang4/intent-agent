import {validObservation} from './recognizer.mjs';

// Each user has one clock. Polls advance the validation cutoff but never
// the opening timestamp used for an interval between two different apps.
export function openingClock(){
  let start,lastTime;
  return event=>{
    if(!validObservation(event))throw Error('Invalid app observation');
    const same=start?.s===event.s;
    const repeat=same&&start.app===event.app;
    if(event.t<lastTime||event.t===lastTime&&!repeat)throw Error('Unordered app observations');
    lastTime=event.t;
    if(repeat)return null;
    const from=same?start.app:null,gap=same?event.t-start.t:0;
    start=event;
    return {from,gap};
  };
}

// Project only the final cutoff of a primed log. Empty logs stay empty.
export function mapStream(stream,project){
  return {
    advance:input=>project(stream.advance(input)),
    prime(events){
      const last=stream.prime(events);
      return last===null?null:project(last);
    }
  };
}

export const compareDestinations=(a,b)=>b.score-a.score||a.app_id.localeCompare(b.app_id);
