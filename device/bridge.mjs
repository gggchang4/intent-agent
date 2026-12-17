import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';

export const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export const temp=join(process.env.TEMP,'a1-usb-test-1216');
export const apps={bili:'yylx.danmaku.bili',map:'com.amap.hmapp',mall:'com.tmall.tmall4hmos',
  clock:'com.huawei.hmos.clock',calc:'com.huawei.hmos.calculator',home:'com.ohos.sceneboard'};
export function connect(){
  const root=process.env.HDC_AGENT_DIR || 'C:/Projects/hdc-agent';
  const proc=spawn(join(root,'.venv/Scripts/python.exe'),['-X','utf8','-m','hdc_agent','serve','--config',join(temp,'device.json'),
    '--output-root',join(temp,'runs')],{cwd:root,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const replies=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  let id=0, last;
  async function call(method,params={}){
    proc.stdin.write(JSON.stringify({id:++id,method,params})+'\n');
    const line=await replies.next();
    if(line.done)throw Error('HDC session closed');
    const response=JSON.parse(line.value);
    if(response.id!==id || !response.result)throw Error(JSON.stringify(response.error));
    return response.result;
  }
  async function observe(wait=0){
    if(wait)await sleep(wait);
    const start=performance.now();
    const obs=await call('observe',{tree:true,image:false,ocr:false});
    if(obs.channels.tree.status!=='ok') throw Error('控件树不可用');
    last={...obs,elapsed:Math.round(performance.now()-start),stamp:performance.now(),
      app:obs.focused_bundles.find(b=>Object.values(apps).includes(b))??obs.focused_bundles[0]};
    return last;
  }
  async function act(tool,args={}){
    if(!last)throw Error('no current observation');
    const r=await call('act',{action:{observation_id:last.id,tool,arguments:args},observe_after:false});
    if(r.execution_status!=='succeeded')throw Error('动作未确认 '+r.execution_status+' '+String(r.error||''));
    return r;
  }
  async function launch(app,wait=1800){
    await observe();
    await act('launch_app',{bundle:apps[app]});
    return observe(wait);
  }
  return {call,observe,act,launch,close(){proc.stdin.end()}};
}
export function brief(obs){
  console.log(obs.focused_bundles,obs.elements.length,obs.elapsed+'ms');
  if (![apps.map,apps.mall,apps.bili,apps.clock,apps.calc].includes(obs.app)) return;
  console.log(obs.elements.filter(e=>e.text?.trim()||e.clickable&&e.node_id)
    .filter(e=>!e.text?.match(/\d{8,}/)&&e.bounds[1]>85)
    .map(e=>[e.ref.split(':').at(-1),e.clickable?'*':'',e.text?.slice(0,25)||e.node_id?.slice(-20),e.role,e.bounds.join(',')].join(' ')).slice(0,74).join('\n'));
}
