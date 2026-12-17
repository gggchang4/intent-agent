import fs from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { temp } from './bridge.mjs';
import { prepare } from '../demo/engine.mjs';

const root = new URL('results/', import.meta.url);
const rows = fs.readdirSync(root).filter(f=>f.endsWith('.json')).sort()
  .map(k=>JSON.parse(fs.readFileSync(new URL(k,root))));
const base = join(temp, 'runs');
const archive = new URL('observations.json',import.meta.url);
const fromHDC = process.argv.includes('--from-hdc');
const groups = fromHDC ? fs.readdirSync(base).filter(f=>fs.existsSync(join(base,f,'events.jsonl')))
  .map(f=>fs.readFileSync(join(base,f,'events.jsonl'),'utf8').trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x)))
  : JSON.parse(fs.readFileSync(archive));
const clips=[];
function clip({r,before,after,start,end,post,node}) {
  // 仅保留实际点击控件、核验所需公开标签和列表顺序。
  const allowed=new Set('故宫博物院 分享 路线 门票 公共交通 驾车 开始导航 现在出发 公交 故宫纪录片 综合 影视 播放多 简介 评论 高德推荐 火车 价格最低 耗时最短'.split(' '));
  const markers=new Set(['alarmWatch','worldWatch','id_stopwatch','id_timer']);
  const minimal=o=>{
    const elements=[];
    for(const e of o.elements){
      if(o===before && e.ref===node.ref){
        elements.push({ref:r.gold.action.target_id,text:r.gold.action.label,role:e.role,bounds:e.bounds});
      }else if(markers.has(e.node_id)){
        elements.push({node_id:e.node_id});
      }else if(allowed.has(e.text)){
        elements.push({text:e.text,role:e.role,bounds:e.bounds});
      }else if(r.id==='06-bili-play' && o===after && e.text?.includes(node.text.slice(0,25))){
        elements.push({text:node.text.slice(0,25)});
      }else if(['04-bili-search','05-bili-sort'].includes(r.id) && e.text===topVideo(o)){
        elements.push({text:e.text.slice(0,25),role:e.role,bounds:e.bounds});
      }else if(['11-rail','12-sort'].includes(r.id)&&/^\d{1,2}(?:小时|时)\d{0,2}分?$/.test(e.text)){
        elements.push({text:e.text});
      }
    }
    return {id:o.id.slice(0,10),focused_bundles:[r.gold.action.app_id],viewport:o.viewport,source_node_count:o.elements.length,elements};
  };
  return [{kind:'observation',data:{observation:minimal(before)}},
   {kind:start.kind,utc:start.utc,data:{tool:start.data.tool,arguments:{target:r.gold.action.target_id}}},
   {kind:end.kind,utc:end.utc,data:{receipt:{id:end.data.receipt.id,observation_id:before.id.slice(0,10),execution_status:end.data.receipt.execution_status}}},
   {kind:post.kind,utc:post.utc,data:{observation:minimal(after)}}];
}
const hash=frames=>createHash('sha256').update(JSON.stringify(frames)).digest('hex');
const has=(o,...texts)=>texts.every(t=>o.elements.some(e=>e.text===t));
const field=(o,name)=>o.elements.some(e=>e.node_id===name);
const topVideo=o=>o.elements.find(n=>n.role==='Text'&&n.bounds[1]>570&&n.bounds[1]<850&&
  n.bounds[0]>o.viewport[0]*.42&&n.bounds[0]<o.viewport[0]*.55&&n.text?.length>6)?.text;
const times=o=>o.elements.map(e=>/^(\d{1,2})(?:小时|时)(\d{0,2})分?$/.exec(e.text))
  .filter(Boolean).map(m=>Number(m[1])*60+Number(m[2]));
const sorted=xs=>xs.length>1&&xs.every((v,i)=>!i||xs[i-1]<=v);
const checks={
  '01-map-select':(_,o)=>has(o,'故宫博物院','分享','路线','门票')&&!o.elements.some(n=>n.role==='TextInput'&&n.text==='故宫博物院')&&'景点详情出现分享、门票和路线',
  '02-map-route':(_,o)=>has(o,'故宫博物院','公共交通','驾车','开始导航')&&'出现驾车方案和公共交通选项',
  '03-map-transit':(_,o)=>has(o,'故宫博物院','公共交通','现在出发','公交')&&!has(o,'开始导航')&&'出现公交换乘方案，驾车导航入口消失',
  '04-bili-search':(_,o)=>has(o,'故宫纪录片','综合','影视','播放多')&&topVideo(o)?.includes('故宫')&&'出现故宫相关视频、综合分类和排序控件',
  '05-bili-sort':(b,o)=>has(o,'故宫纪录片','播放多')&&topVideo(o)&&topVideo(b)&&topVideo(b)!==topVideo(o)&&'同一查询下首条视频标题改变',
  '06-bili-play':(_,o,n)=>has(o,'简介','评论')&&o.elements.some(e=>e.text?.includes(n.text.slice(0,25)))&&!has(o,'播放多')&&'视频标题匹配，出现简介和评论',
  '07-world':(b,o)=>field(b,'alarmWatch')&&field(o,'worldWatch')&&'闹钟页切换到世界时钟',
  '08-stopwatch':(b,o)=>field(b,'worldWatch')&&field(o,'id_stopwatch')&&'世界时钟切换到秒表',
  '09-timer':(b,o)=>field(b,'id_stopwatch')&&field(o,'id_timer')&&'秒表切换到计时器',
  '10-direct':(_,o)=>has(o,'故宫博物院','公共交通','现在出发','高德推荐','公交')&&'故宫博物院公共交通方案出现',
  '11-rail':(b,o)=>has(b,'现在出发')&&has(o,'故宫博物院','火车','价格最低','耗时最短')&&times(o).length>1&&'出现火车列表和行程耗时排序选项',
  '12-sort':(b,o)=>times(b).length>1&&!sorted(times(b))&&sorted(times(o))&&'列车耗时从无序变为升序'
};
assert.deepEqual(rows.map(r=>r.id),Object.keys(checks));
const verified=[];
for (const r of rows) {
  const a=r.audit, v=r.frames.at(-1).current_view;
  const session=groups.filter(g=>g.some(e=>e.data.receipt?.id===a.receipt_id));
  assert.equal(session.length,1);
  const events=session[0], i=events.findIndex(e=>e.data.receipt?.id===a.receipt_id);
  const start=events.slice(0,i).findLast(e=>e.kind==='action_start');
  const before=events.slice(0,i).findLast(e=>e.kind==='observation').data.observation;
  const end=events[i], receipt=end.data.receipt;
  const post=events.slice(i+1).find(e=>e.kind==='observation'||e.kind==='action_start');
  assert.equal(post.kind,'observation');
  const after=post.data.observation;
  assert.equal(start.data.tool,'tap');
  assert.equal(receipt.execution_status,'succeeded');
  assert.equal(receipt.observation_id,before.id);
  assert.equal(before.id.slice(0,10),v.id);
  assert.equal(before.source_node_count??before.elements.length,a.node_count);
  assert.ok(before.focused_bundles.includes(v.app_id)&&after.focused_bundles.includes(v.app_id));
  const node=before.elements.find(n=>n.ref===start.data.arguments.target);
  const key=fromHDC?'k'+node.ref.split(':').at(-1):node.ref;
  assert.equal(key,r.gold.action.target_id);
  assert.equal(node.text.slice(0,25),r.gold.action.label);
  assert.equal(a.input_hash,hash(r.frames));
  assert.ok(r.frames.every(f=>Date.parse(f.available_at)<=Date.parse(r.started_at)));
  assert.ok(Date.parse(r.started_at)<start.utc*1000);
  assert.ok(Math.abs(Date.parse(a.tap_at)-start.utc*1000)<100);
  const evidence=checks[r.id](before,after,node);
  assert.ok(evidence,r.id);
  const obj=prepare(r.frames).options.find(c=>c.target_id===key).object_id;
  const rank=r.output.next_actions.findIndex(c=>c.type==='tap'&&c.target_id===key&&c.object_id===obj&&
    r.output.observed.view===v.window+':'+v.id&&r.output.observed.foreground_app_id===v.app_id)+1;
  assert.equal(a.rank,rank||null);
  assert.equal(r.scores.action,rank===1);
  assert.equal(r.scores.action_top3,rank>0&&rank<=3);
  assert.equal(r.scores.on_time,rank===1&&a.lead_ms>0);
  assert.equal(r.scores.task,r.output.current_task.task_type===r.gold.task_type);
  assert.equal(r.scores.intent,r.output.user_intents[0].intent_type===r.gold.intent);
  assert.equal(a.verified,true);
  if(fromHDC)clips.push(clip({r,before,after,start,end,post,node}));
  verified.push({id:r.id,receipt_id:receipt.id,target_id:key,postcondition:evidence,frame_sha256:a.input_hash,
    hdc_action_ms:Math.round((end.utc-start.utc)*1000),observed_after_ms:Math.round((post.utc-start.utc)*1000)});
}
if(fromHDC)fs.writeFileSync(archive,JSON.stringify(clips,null,2)+'\n');
fs.writeFileSync(new URL('evidence.json',import.meta.url),JSON.stringify(verified,null,2)+'\n');
console.log(verified.length+' 条 HDC 触控回执、后续界面、输入哈希和预测排名逐项核验通过。');
