import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare } from '../demo/engine.mjs';
import { screen, gesture } from '../demo/context/aix/screen.mjs';
import { ownerCue } from '../demo/context/aix/owner.mjs';

const root=[0,null,[0,0,100,200],'Layout',''];
const locator=seq=>({seq,revision:1,window:'w',view:'v'+seq,app_id:null});
function frame(seq,nodes,action,ui={}) {
  const time=new Date(seq*1000).toISOString();
  return {seq,session:'session',schema_version:1,revision:1,event_at:time,available_at:time,
    kind:action?'user_action':'state_change',action,system_actions:[],
    context:{foreground_app_id:null,user_ref:'test'},
    current_view:{id:'v'+seq,window:'w',app_id:null,page:null,targets:{},entities:{}},
    ui:{...locator(seq),version:1,kind:'window',clock:'ordinal',title:null,modal:false,
      ime:[],overlay:[],keys:[],nodes,size:[100,200],...ui}};
}
function input(nodes,point,{kind='tap',ui={},after='后屏',sensitive=false}={}) {
  const frames=[frame(1,[root,...nodes],null,ui),
    frame(2,[[0,null,[0,0,100,200],'Text','',after]],{type:kind,app_id:null,sensitive},{before:locator(1),point})];
  const ctx = prepare(frames);
  const [before, current] = ctx.surfaces;
  const { event } = ctx.state.trajectory[1];
  const motion = gesture(event, screen(before, false), current, sensitive, before);
  return [before, event, { ...motion, seq: event.seq, kind: event.kind, protected: sensitive }];
}
const read=(...args)=>ownerCue(...input(...args));
const choice=flag=>[
  [1,0,[0,0,102,202],'WebView','SF'],
  [2,1,[5,38,95,60],'Row','T'],
  [3,2,[6,41,17,55],'Toggle',flag],
  [4,2,[20,40,33,58],'Text','','乙'],
  [5,2,[39,40,93,58],'Text','','雨天']
];

test('on-point text and a separate explicit state stay observations of the preceding row',()=>{
  const args=input(choice('TC'),[45,42]);
  const before=structuredClone(args);
  assert.equal(args[1].association.status,'unknown');
  const [surface, event, motion] = args;
  assert.deepEqual(ownerCue(surface, structuredClone(event), motion), ownerCue(...args));
  assert.deepEqual(ownerCue(...args),{kind:'同排选项',labels:['雨天'],state:'已勾选'});
  assert.deepEqual(args,before);
  assert.deepEqual(read(choice('TU'),[45,42],{after:'完全不同'}),{kind:'同排选项',labels:['雨天'],state:'未勾选'});
  assert.deepEqual(read(choice('TC'),[45,42],{after:'完全不同'}),ownerCue(...args));
  assert.equal(read([...choice('TC'),[6,2,[34,40,37,52],'Toggle','TU']],[45,42])?.state,null);
  assert.equal(read([...choice('TC'),[6,0,[6,38,16,59],'Overlay','']],[45,42])?.state,null);
});

test('a nonmatching gesture gives a location only, never a new target',()=>{
  const items=[[1,0,[4,55,96,80],'Button','T','放大']];
  const args=input(items,[23,69],{kind:'long_press'});
  assert.equal(args[1].association.reason,'no_control');
  assert.deepEqual(ownerCue(...args),{kind:'触点处候选区域',labels:['放大'],state:null});
  assert.equal(read(items,[23,69]),null);
  assert.equal(read(items,[23,69],{kind:'swipe'}),null);
  assert.equal(read(items,[23,80],{kind:'long_press'}),null);
});

test('a single chain of identical bounds can supply the wrapper caption',()=>{
  const items=[
    [1,0,[0,20,100,100],'Layout','',null,'预览图'],
    [2,1,[0,20,100,100],'Scroll','S'],
    [3,2,[0,20,100,100],'Image','']
  ];
  assert.deepEqual(read(items,[70,66]),{kind:'触点处候选区域',labels:['预览图'],state:null});
  assert.equal(read([...items,[4,1,[1,22,13,36],'Button','T','另一个控件']],[70,66]),null);
  assert.equal(read([items[0],items[1],[3,2,[2,20,97,100],'Image','']],[70,66]),null);
});

const card=()=>[
  [1,0,[0,18,98,65],'Card','T'],
  [2,1,[4,20,90,32],'Text','','方案 1'],
  [3,1,[4,34,90,46],'Text','','浅色'],
  [4,1,[4,49,35,63],'Button','T','预览']
];
test('a small pressable card may supply separate passive siblings, without repeating the baseline',()=>{
  const args=input(card(),[14,54]);
  const [s,e,m]=args;
  assert.equal(m.direct,'预览');
  assert.deepEqual(ownerCue(s,e,{...m,local:['方案 1']}),{kind:'同一卡片',labels:['浅色'],state:null});
  assert.equal(ownerCue(s,e,{...m,local:['方案 1','浅色']}),null);
  const bad=card();
  bad[0][4]='S';
  assert.equal(ownerCue(...input(bad,[14,54])),null);
  assert.equal(read([...card(),[5,1,[55,49,90,63],'Button','T','其他']],[14,54]),null);
});

test('a compact unnamed row can keep aligned passive fields away from its side action',()=>{
  const rows=[
    [1,0,[0,10,100,33],'Row','T'],
    [2,1,[5,11,48,18],'Text','','第一组'],
    [3,1,[5,23,65,30],'Text','','字段乙'],
    [4,1,[70,12,95,30],'Button','T','其他'],
    [5,0,[0,33,100,56],'Row','T'],
    [6,5,[5,34,48,40],'Text','','下一组']
  ];
  assert.deepEqual(read(rows,[35,20]),{kind:'候选区域',labels:['第一组','字段乙'],state:null});
  assert.equal(read(rows,[78,16]),null);
  assert.equal(read([...rows,[7,0,[20,26,40,29],'View','']],[35,20]),null);
});

test('one row action can share its passive caption, but adjacent equal tiles cannot',()=>{
  const items=[
    [1,0,[0,0,100,200],'Scroll','SF'],
    [2,1,[1,22,99,40],'Group',''],
    [3,2,[4,24,47,38],'Text','','周日'],
    [4,2,[64,24,94,38],'Text','T','预约']
  ];
  assert.deepEqual(read(items,[71,31]),{kind:'同一行',labels:['周日'],state:null});
  items[2][2]=[4,24,34,38];
  assert.equal(read(items,[71,31]),null);
  items[2][2]=[4,22,60,24];
  assert.equal(read(items,[71,31]),null);
});

test('unknown roots, ambiguous hits, clipping and occlusion cannot supply a label',()=>{
  const items=choice('TC');
  const point=[45,42];
  assert.equal(read([...items,[9,0,[38,35,60,65],'Button','T','重叠'] ],point),null);
  assert.equal(read([...items,[9,0,[42,40,54,52],'View',''] ],point),null);
  assert.equal(read(items,point,{ui:{ime:[[0,40,100,200]],keys:[[9,[40,40,65,65],'按键']]}}),null);
  assert.equal(read(items,point,{ui:{overlay:[[80,46,100,48]]}}),null);
  const orphan=choice('TC');
  orphan[0][1]=23;
  assert.equal(read(orphan,point),null);
  const clipped=choice('TC');
  clipped[4][2]=[39,40,104,58];
  assert.equal(read(clipped,point),null);
});

test('no new text from protected observations, broken chronology, fields or resource names',()=>{
  const [s,e,m]=input(choice('TC'),[45,42]);
  for (const invalid of [{source:9},{gap:true},{protected:true},{seq:13}])
    assert.equal(ownerCue(s,e,{...m,...invalid}),null);
  assert.equal(ownerCue(null,e,m),null);
  assert.equal(ownerCue(s,{...e,association:{...e.association,status:'conflict'}},m),null);
  assert.equal(read(choice('TC'),[45,42],{sensitive:true}),null);
  for (const args of [['TEF','输入'],['TD','旧值'],['T','〔隐去〕'],['T',null,null,'提示','资源'],
                      ['T','提示',null,'提示','资源']])
    assert.equal(read([[1,0,[4,30,94,90],'View',...args]],[20,45],{kind:'long_press'}),null);
});

test('a known toggle caption does not cause fallback to a different card label', () => {
  function node(id, parent, box, text, can = [], state = []) {
    return { node: id, parent, box, fields: { text }, words: text ? [text] : [], can, state };
  }
  const card = node(1, null, [0, 0, 90, 46], null, ['tap']);
  const heading = node(2, 1, [5, 2, 85, 18], '偏好设置');
  const row = node(3, 1, [5, 20, 85, 42], null, ['tap']);
  const toggle = node(4, 3, [6, 22, 16, 38], null, ['tap'], ['checked']);
  const label = node(5, 3, [20, 21, 80, 39], '提醒');
  const nodes = [card, heading, row, toggle, label];
  const surface = {
    ui: { seq: 1, size: [100, 200], overlay: [] }, nodes,
    map: new Map(nodes.map(n => [n.node, n])),
    children: new Map([[1, [heading, row]], [3, [toggle, label]]])
  };
  const association = { source: 'geometry', status: 'unknown', reason: 'unnamed_region', region: row };
  const event = { seq: 2, kind: 'tap', point: [32, 30], association };
  const motion = { source: 1, seq: 2, kind: 'tap', node: 3 };
  assert.deepEqual(ownerCue(surface, event, motion), { labels: ['提醒'], state: '已勾选', kind: '同排选项' });
  assert.equal(ownerCue(surface, event, { ...motion, local: ['提醒'] }), null);
});
