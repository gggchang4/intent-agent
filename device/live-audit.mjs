import {readFileSync,readdirSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {temp,apps} from './bridge.mjs';
import {videoCards} from './video-cards.mjs';
import {labels} from '../demo/model.mjs';
import {check} from './replay-v2.mjs';
const path=join(temp,'runs');
const groups=readdirSync(path).filter(f=>existsSync(join(path,f,'events.jsonl'))).map(f=>
  readFileSync(join(path,f,'events.jsonl'),'utf8').trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x)));
const dir=new URL('v2/live/',import.meta.url);
const rows=readdirSync(dir).sort().filter(f=>f.endsWith('.json')).map(f=>JSON.parse(readFileSync(new URL(f,dir))));
const cases=[];
for(const row of rows){
 const f=row.frames.at(-1),view=f.current_view;
 const log=groups.find(g=>g.some(e=>e.data.receipt?.id===row.audit.receipt_id));
 const i=log.findIndex(e=>e.data.receipt?.id===row.audit.receipt_id);
 const receipt=log[i].data.receipt, started=log.slice(0,i).findLast(e=>e.kind==='action_start');
 const before=log.slice(0,i).findLast(e=>e.kind==='observation').data.observation;
 const next=log.slice(i+1).find(e=>e.kind==='action_start'||e.kind==='observation');
 assert.equal(next.kind,'observation');
 const after=next.data.observation;
 assert.ok(before.id.startsWith(view.id)&&receipt.observation_id===before.id);
 assert.ok([before,after].every(o=>o.focused_bundles.includes(view.app_id)));
 assert.equal(createHash('sha256').update(JSON.stringify(row.frames)).digest('hex'),row.audit.input_hash);
 assert.equal(receipt.execution_status,'succeeded');
 assert.equal(started.data.tool,'tap');
 const node=before.elements.find(e=>e.ref===started.data.arguments.target);
 assert.equal('k'+node.ref.split(':').at(-1),row.gold.action.target_id);
 assert.equal(node.text.slice(0,25),row.gold.action.label);
 assert.ok(row.frames.every(f=>Date.parse(f.available_at)<=Date.parse(row.started_at)) && Date.parse(row.started_at)<started.utc*1000);
 const has=(...words)=>words.every(w=>after.elements.some(e=>e.text===w));
 const op=view.targets[row.gold.action.target_id].operation;
 let proof,partial=false;
 if(op==='view_routes'){
    const modes=['公共交通','驾车','火车','步行','打车'].filter(w=>has(w));
    assert.ok(has('我的位置',row.gold.action.region)&&modes.length>=2);
    proof='路线页的目的地匹配，出行方式包括'+modes.join('、');
    row.gold.next_task_type='route_planning';row.gold.transition='new';
 }else if(op==='open_place'){
    assert.ok(has(row.gold.action.label,'分享','路线')&&!after.elements.some(e=>e.role==='TextInput'&&e.text===node.text));
    proof='地点详情显示路线及分享入口';
 }else if(op==='open_video'){
    assert.ok(has('简介','评论')&&!has('播放多'));
    assert.equal(videoCards(before)[0].ref,node.ref);
    partial=!after.elements.some(e=>e.text?.includes(node.text.slice(0,20)));
    proof=partial?'首条标题控件与回执匹配，已进入视频页，详情标题未核实':'标题与视频详情匹配';
 }else{
    assert.ok(view.app_id===apps.bili&&has('综合','播放多',row.gold.action.region)&&videoCards(after).length>=2);
    if(op==='filter')assert.notEqual(videoCards(before)[0].text,videoCards(after)[0].text);
    proof=op==='filter'?'同一关键词的首个视频标题改变':'同一查询出现分类、排序和视频卡片';
 }
 assert.equal(row.audit.verified,!partial);
 const scores=check(row,row.frames,row.output);
 scores.on_time=scores.action&&row.audit.predicted_before_tap;
 if(partial)for(const key in scores)scores[key]=null;
 cases.push({...row,scores,proof});
}
assert.equal(cases.length,6);
const report={generated_at:new Date().toISOString(),model:'Agent 1 v2 · 新真机验证',labels:{...labels,place_lookup:'查找地点'},cases};
writeFileSync(new URL('v2/live.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(cases.map(c=>[c.id,c.proof,c.scores.action,c.scores.next_task]));
