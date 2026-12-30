import test from 'node:test';
import assert from 'node:assert/strict';
import {uiSignals,bindTouch,validateSignals} from '../demo/observation/signals.mjs';

const node=(attributes,children=[])=>({_omitted:3,attributes,children});
const root=children=>[node({bundleName:'fixture',focused:'true',bounds:'[0,0][300,600]'},children)];
const button=(text,bounds,other={})=>node({text,bounds,clickable:'true',...other});
const tree=root([
  node({type:'Heading',text:'订单',bounds:'[0,0][300,50]'}),
  node({clickable:'true',bounds:[10,160,290,310]},[
    node({text:'商品',bounds:[30,170,140,200]}),
    node({text:'￥199.00',bounds:[30,230,100,260]}),
    button('支付',[190,240,290,310])
  ]),
  button('',[0,520,100,600],{id:'privateChatTab'}),
  button('我的',[100,520,200,600],{selected:'true'}),
  node({scrollable:'true',longClickable:'true',bounds:[0,80,300,500]})
]);

test('按区域合并同一按钮中的对象，嵌套按钮保留独立操作，技术提示不等于文字',()=>{
  const before=structuredClone(tree);
  assert.deepEqual(uiSignals(tree,'fixture'),{
    regions:[
      {zone:'top',title:'订单'},
      {zone:'middle',tap:['支付','商品·金额']},
      {zone:'bottom',tap:['我的'],selected:['我的']}
    ],weakId:['消息'],scroll:true,longPress:true
  });
  assert.deepEqual(tree,before);
  assert.equal(uiSignals(tree,'other'),null);
  assert.equal(uiSignals([...tree,...tree],'fixture'),null);
});

test('只允许通用语义标签，密码、非焦点、不可见与屏外控件不得提供线索',()=>{
  const rect=[0,10,120,70];
  const ui=root([
    button('private-name',rect),button('消息',rect,{visible:'false'}),
    button('快递',[500,0,600,70]),button('设置',rect,{opacity:'0'}),
    node({type:'Password'},[button('支付',rect)]),
    node({type:'TextInput',text:'private-message',id:'private-id',bounds:rect})
  ]);
  ui.push(node({focused:'false',text:'分享'}));
  assert.deepEqual(uiSignals(ui,'fixture'),{regions:[{zone:'top',text:['输入框']}]});
});

test('触点须有完整版本与时间，选择最深可点控件，拒绝重叠、无标题和失效记录',()=>{
  const id={user:'u',session:'s',bundle:'fixture',view:'v',seq:2,revision:0};
  const snapshot={...id,tree,availableAt:100};
  const event={...id,type:'tap',x:205,y:279,at:110,availableAt:120};
  assert.deepEqual(bindTouch(snapshot,event,120),{zone:'middle',target:'支付',type:'tap',source:'hit_test'});
  assert.equal(bindTouch(snapshot,{...event,x:45},120).target,'商品·金额');
  for(const patch of [{user:'b'},{session:'b'},{bundle:'b'},{view:'b'},{seq:1},{revision:1},
    {x:1,y:530},{x:300},{x:null},{x:undefined},{at:99},{at:125},{availableAt:130},{type:'click'}])
    assert.equal(bindTouch(snapshot,{...event,...patch},120),null);
  const overlap=root([button('返回',[0,200,250,300]),button('收藏',[10,230,280,320])]);
  assert.equal(bindTouch({...snapshot,tree:overlap},event,120),null);
});

const frame={context:{foreground_app_id:'app2'},current_view:{app_id:'app2'}};
const entry={...frame,current_view:null};

test('观测允许空摘要与安全的多词标题，校验不改变字段顺序和内容',()=>{
  const signals={source:{app:'org.example_source:main',last:{},
    earlier:{visible:['快递·订单','距离','输入框','时长'],weakId:['购物车']}},
    device:{mediaSession:true,camera:false,call:false},
    touch30s:{prior:{click:2,longClick:0},current:{swipe:3,unknown:1}},
    current:uiSignals(tree,'fixture')};
  const before=JSON.stringify(signals);
  assert.equal(validateSignals(signals,frame),true);
  assert.equal(JSON.stringify(signals),before);
  assert.equal(validateSignals({},entry),true);
  assert.equal(validateSignals({source:{app:'app1'}},entry),true);
  assert.equal(validateSignals({current:{}},frame),true);
  assert.equal(validateSignals({current:{}},entry),false);
  assert.equal(validateSignals(signals,{...frame,current_view:{app_id:'elsewhere'}}),false);
});

test('拒绝未知字段、个人原文、原始技术 ID 和文本伪装的计数',()=>{
  const invalid=[null,[],1,{raw:'private-message'},{current:{text:'private-message'}},
    {source:{last:{}}},{source:{app:'text with spaces'}},{source:{app:'app1',last:{visible:['订单·private']}}},
    {source:{app:'app1',last:{weakId:['privateChatTab']}}},{source:{app:'a',last:{url:'private'}}},
    {touch30s:{click:2}},{touch30s:{current:{click:-1}}},{touch30s:{prior:{click:'1'}}},
    {touch30s:{prior:{unknown:1.5}}},{touch30s:{prior:{swipe:Infinity}}},
    {device:{camera:'false'}},{device:{battery:true}},{current:{scroll:1}},
    {current:{weakId:['输入框']}},{current:{regions:[{zone:'top',title:'private-name'}]}},
    {current:{regions:[{zone:'left',text:['搜索']}]}},{current:{regions:[{zone:'top',tap:['支付·￥99.00']}]}},
    {current:{regions:[{zone:'top',tap:['商品·订单·支付·详情']}]}},
    {current:{regions:[{zone:'top',tap:['设置']},{zone:'top',text:['支付']}]}},
    {current:{regions:[{zone:'top',text:['搜索','点\u200b赞']}]}},{current:{weakId:['消息','消息']}}];
  for(const signals of invalid)assert.equal(validateSignals(signals,frame),false);
});

test('只接收普通数据字段，不执行自定义访问器或序列化函数',()=>{
  const injected=()=>assert.fail('accessor executed');
  const hidden=Object.defineProperty({},'toJSON',{value:injected});
  const array=Object.defineProperty(['消息'],'0',{get:injected});
  for(const signals of [hidden,Object.create({source:{app:'test'}}),JSON.parse('{"__proto__":{}}'),
    {get device(){return injected();}},{current:{weakId:array}},
    {current:{weakId:Object.assign(['消息'],{toJSON:injected})}}])
    assert.equal(validateSignals(signals,frame),false);
});
