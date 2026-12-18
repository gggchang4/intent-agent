// Local, private inputs for paired application replay. Never persist these rows.
import assert from 'node:assert/strict';
import {contextPeople,richPrefix,requestFrames} from './real-context.mjs';
import {applicationIndices,partition} from './real-sequence.mjs';

const observation=({app,t},user_ref,s)=>({app,t,user_ref,s,available_at:new Date(t).toISOString()});

function prefix(user,session,visits,j){
  const frames=richPrefix(user,session,visits,j,[]);
  delete frames.at(-1).context.previous_completed_sessions;
  return frames;
}

// Each row has two input cutoffs. firstFrames/firstInput are available at
// firstT, frames/input at the first focused tree (or firstT if absent).
// suffix, y, viaHome, nextT and until are evaluation metadata only.
export function* samples(people){
  for(const {user,blocks} of people){
    const {cut}=partition(blocks),paths=new Map();
    let history=[],rawHistory=[],catalog=new Map();
    for(const [i,visits] of blocks.flatMap(b=>b.sessions).entries()){
      const session=user+'-'+i,learn=i<cut;
      const indices=applicationIndices(visits);
      const known=new Map(catalog),completed=new Set();
      let k=0;
      for(const [j,v] of visits.entries()){
        known.set(v.app,{name:v.bundle});
        if(j!==indices[k])continue;
        const from=k?visits[indices[k-1]].app:null;
        const path=JSON.stringify([from,v.app]);
        const frames=prefix(user,session,visits,j);
        const input=requestFrames(frames,v);
        const t=v.ui?.at??v.t;
        assert.ok(t>=v.t&&(!visits[j+1]||t<visits[j+1].t),'Tree outside current visit');
        let firstFrames=frames,firstInput=input;
        if(t>v.t){
          // Device signals were sampled through tree completion, too.
          const visible=visits.slice(Math.max(0,j-31),j);
          visible.push({...v,ui:null,device:null});
          firstFrames=prefix(user,session,visible,visible.length-1);
          firstInput=requestFrames(firstFrames,v);
        }
        k++;
        const next=visits[indices[k]];
        if(next)completed.add(path);
        // Receipt data is independent of the 32-frame inference window.
        const suffix=learn&&next?visits.slice(j+1,indices[k]+1).map(({app,t})=>({app,t})):[];
        yield {user,session,learn,app:v.app,from,n:paths.get(path)??0,
          frames,input,firstFrames,firstInput,firstT:v.t,t,hasUI:!!v.ui,
          profiles:Object.fromEntries(known),installedApps:[...known.keys()],history,rawHistory,
          suffix,y:next?.app??null,nextT:next?.t??null,until:v.last-t,
          viaHome:next?visits.slice(j+1,indices[k]).some(a=>a.app==='home'):null};
      }
      if(!learn)continue;
      // Appending to shared arrays would leak future sessions into earlier rows.
      const raw=visits.map(v=>observation(v,user,session));
      rawHistory=rawHistory.concat(raw);
      history=history.concat(indices.map(j=>raw[j]));
      catalog=known;
      for(const path of completed)paths.set(path,(paths.get(path)??0)+1);
    }
  }
}

export const traces=root=>[...samples(contextPeople(root))];
