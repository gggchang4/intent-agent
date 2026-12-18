import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {invokeLegacy} from '../../demo/model.mjs';
import {isCurrent} from '../../replay/chain.mjs';
import {apps, connect, sleep} from '../bridge.mjs';
import {screen, ts, visible} from '../probe.mjs';
import {withDevice} from './capture.mjs';

const airport = '北京大兴国际机场';
const details = {搜周边:'nearby_search', 收藏:'favorite', 分享:'open_share_panel', 路线:'view_routes'};
const modes = ['火车','飞机','驾车','公共交通','打车','步行','骑行','客车','公交地铁'];
const filters = ['高级筛选','出发最早','耗时最短','价格最低'];
const pilot = [['detail','home'], ['route','calc']];
const learn = 'DH RC RC DH RC DH DH RC DH RC RC DH'.split(' ');
const test = 'RC DH RC RC DC DH DH RC RH DH RC RC DH RC'.split(' ');
const formal = [...learn,...test].map(([page,app]) =>
  [page === 'D' ? 'detail' : 'route', app === 'C' ? 'calc' : 'home']);
const has = (o, label) => o.elements.some(n => n.text === label);

function requireFront(o, app) {
  if (o.app !== apps[app] || o.focused_bundles.length !== 1 ||
      o.elements.some(n => /Dialog|Popup|Alert/.test(n.role) ||
        ['允许','始终允许','同意','暂不','取消','确定','知道了','立即更新'].includes(n.text))) {
    throw Error('前台或弹窗不在实验范围，停止');
  }
}

// Only exact public labels are projected into the frames. Neither origin nor route listing is retained.
function mapState(o) {
  requireFront(o, 'map');
  if (!has(o,airport)) throw Error('无法确认公开测试地点');
  const fields = o.elements.filter(n => n.role === 'TextInput');
  if (fields.length) {
    if (fields.length === 1 && fields[0].text === airport && has(o,'搜索')) return 'suggestions';
    throw Error('未知输入框');
  }
  if (modes.filter(k => has(o,k)).length >= 2 && has(o,'我的位置')) return 'route';
  if (has(o,'路线') && has(o,'分享') && has(o,'搜周边')) return 'detail';
  throw Error('不在已确认的测试页面');
}

function mapView(o) {
  const state = mapState(o), h = o.viewport[1];
  const detail = state === 'detail';
  if (!detail && state !== 'route') throw Error('无可用测试控件');
  const controls = o.elements.filter(n => n.source === 'ui_tree' && n.role === 'Text' && n.bounds[3] < h &&
    (detail ? Object.hasOwn(details,n.text) && n.bounds[1] > h*.83 :
      (modes.includes(n.text) && n.bounds[1] < h*.3 || filters.includes(n.text) && n.bounds[1] > h*.83)));
  const entries = controls.map(node => ({node,label:node.text,object:airport,
    objectType:detail ? '地点' : '路线目的地',
    op:detail ? details[node.text] : modes.includes(node.text) ? 'route_option' : 'filter'}));
  if (new Set(controls.map(n => n.text)).size < 2) throw Error('页面控件不足');
  return screen(o,'map',detail ? '地点详情' : '路线规划',entries);
}

// Only these two taps are allowed. Preparing the map is outside each scored home → map prefix.
function target(o, state) {
  const label = state === 'suggestions' ? airport : '路线';
  const nodes = visible(o,[label]).filter(n => n.role === 'Text' && n.source === 'ui_tree' &&
    (state === 'suggestions' ? n.bounds[1] < o.viewport[1]*.5 : n.bounds[1] > o.viewport[1]*.84));
  if (nodes.length !== 1) throw Error('无法唯一绑定测试控件');
  return nodes[0].ref;
}

async function reposition(d, o, wanted) {
  if (o.app === apps.home) {
    requireFront(o,'home');
    await d.act('launch_app',{bundle:apps.map});
    o = await d.observe(1050);
  }
  for (let steps=0; steps<3; steps++) {
    const state = mapState(o);
    if (state === wanted) return o;
    if (state === 'route') await d.act('back');
    else await d.act('tap',{target:target(o,state)});
    o = await d.observe(1300);
    if (mapState(o) === state) throw Error('测试页面未按预期变化');
  }
  throw Error('测试页面准备失败');
}

function frame(session,seq,o,event_at,current_view=null) {
  return {schema_version:1,session,seq,revision:0,kind:'state_change',action:null,event_at,
    available_at:ts(),current_view,context:{foreground_app_id:o.app,user_ref:'fusion-paired-phone'},system_actions:['back','switch_app']};
}

async function capture(frames) {
  const prefix = frames.map(f => ({...f,context:{foreground_app_id:f.context.foreground_app_id}}));
  const start = performance.now();
  const {model,output:raw,latency_ms,tokens} = await invokeLegacy(prefix,[]);
  const predicted_at = ts();
  const model_ms = Math.round(performance.now()-start);
  if (!isCurrent(raw,frames.at(-1)) || !model || model==='local') throw Error('模型输出未通过版本检查');
  return {frames,model,raw,latency_ms,model_ms,tokens,predicted_at};
}

async function home(d, o) {
  if (o.app === apps.map) mapState(o);
  else requireFront(o,'calc');
  await d.act('home');
  const next = await d.observe(650);
  requireFront(next,'home');
  return next;
}

export async function collect(d, plan, save) {
  let o = await d.observe(), previous;
  for (const [i,[page,destination]] of plan.entries()) {
    if (!['detail','route'].includes(page) || !['home','calc'].includes(destination)) throw Error('实验计划越界');
    if (previous !== page) o = await home(d,await reposition(d,o,page));
    requireFront(o,'home');
    await sleep(140);
    const session = randomUUID();
    const first = frame(session,1,o,ts());
    await sleep(140);
    const at = ts();
    await d.act('launch_app',{bundle:apps.map});
    o = await d.observe(1050);
    if (mapState(o)!==page) throw Error('高德未恢复实验页面');
    const frames = [first,frame(session,2,o,at,mapView(o).input)];
    const result = await capture(frames);
    if (performance.now()-o.stamp > 9000) {
      o = await d.observe();
      if (mapState(o)!==page) throw Error('预测期间页面变化');
    }
    await sleep(175);
    const departure = ts();
    const receipt = destination==='home' ? await d.act('home') :
      await d.act('launch_app',{bundle:apps.calc});
    o = await d.observe(950);
    requireFront(o,destination);
    const next = frame(session,3,o,departure);
    const audit = {predicted_at:result.predicted_at,receipt_id:receipt.id,execution_status:receipt.execution_status,
      verified:receipt.execution_status==='succeeded' && frames.at(-1).available_at < result.predicted_at &&
        result.predicted_at < departure,
      verified_at:next.available_at};
    await save(i,{...result,next,audit,phase:plan===pilot?'pilot':i<learn.length?'learn':'test'});
    if (!audit.verified) throw Error('回执或推理时间不成立');
    previous = page;
    console.log(i+1,page,result.raw.current_task?.task_type,result.raw.current_task?.stage,
      result.raw.user_intents[0]?.intent_type,result.model_ms,destination,audit.verified);
    if (destination === 'calc') o = await home(d,o);
  }
}

if (import.meta.main) {
  const plan = process.argv[2]==='--pilot' ? pilot : process.argv[2]==='--collect' ? formal : null;
  if (!plan) throw Error('请指定 --pilot 或 --collect');
  const root = fileURLToPath(new URL('shadow-runs/',import.meta.url));
  await mkdir(root,{recursive:true});
  const dir = await mkdtemp(join(root,plan===pilot?'fusion-pilot-':'fusion-collect-'));
  console.log(dir);
  const save = (i,row) => writeFile(join(dir,'row-'+String(i+1).padStart(2,'0')+'.json'),
    JSON.stringify(row),{flag:'wx'});
  await withDevice(connect(),d=>collect(d,plan,save));
}
