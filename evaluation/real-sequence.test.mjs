import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {streams} from './real-sequence.mjs';

const front = (elapsed_ms,state,bundle=null) => ({elapsed_ms,state,bundle});
const app = (t,bundle='fixture') => front(t,'app',bundle);
const page = (start,end,layout='trees/screen.json') => ({
  start_elapsed_ms:start,end_elapsed_ms:end,layout,exit_code:0,error:null
});

// In-memory metadata logs only. A layout read must fail the test.
function fixture(t,records) {
  const root = 'virtual', entries = new Map(), log = new Map();
  const entry = (dir,name,type) => {
    if (!entries.has(dir)) entries.set(dir,new Map());
    entries.get(dir).set(name,{name,isFile:()=>type==='file',isDirectory:()=>type==='dir'});
  };
  for (const [dirs,foreground,pages=[]] of records) {
    let dir = root;
    for (const name of dirs) {
      entry(dir,name,'dir');
      dir = join(dir,name);
    }
    for (const [name,data] of [['foreground_samples',foreground],['page_observations',pages]]) {
      entry(dir,name+'.jsonl','file');
      log.set(join(dir,name+'.jsonl'),data.map(x=>JSON.stringify(x)).join('\n'));
    }
    entry(dir,'trees','dir');
    entry(join(dir,'trees'),'screen.json','file');
    entry(join(dir,'trees'),'link.json','link');
  }
  t.mock.method(fs,'realpathSync',() => root);
  t.mock.method(fs,'readdirSync',dir => [...entries.get(dir).values()]);
  t.mock.method(fs,'readFileSync',file => {
    if (!log.has(file)) throw Error('Unexpected file read');
    return log.get(file);
  });
  return options => streams(root,options);
}

test('编号自然排序，封装目录和设备隔离，重复载入不共享对象',t => {
  const read = fixture(t,[
    [['one','run10'],[app(9)]], [['one','run2'],[app(2),front(4,'home')]],
    [['two','wrapped','record'],[app(8)]]
  ]);
  const records = read(), [u,v] = records;
  assert.equal(records.length,2);
  assert.notEqual(u.user,v.user);
  assert.equal(u.blocks.length,2);
  const a = u.blocks[0].sessions[0], b = u.blocks[1].sessions[0];
  assert.equal(a[1].app,'home');
  assert.equal(a[0].app,v.blocks[0].sessions[0][0].app);
  assert.notEqual(a[0].app,'fixture');
  assert.equal(b[0].t-a[0].t,25*3600000+7);
  assert.equal(a[0].t,a[0].last);
  assert.deepEqual(records,read());
  a.length = 0;
  assert.equal(read()[0].blocks[0].sessions[0].length,2);
});

test('连续系统覆盖合算总时长，短遮挡合并同应用，跨边界页面不绑定',t => {
  const read = fixture(t,[[['one','block'],[
    app(0),app(200),front(250,'system_overlay'),front(2100,'system'),app(5250),app(5600),front(6000,'home')
  ],[page(5350,5410),page(0,50),page(200,250),page(251,400),page(5100,5260),page(5800,6001)]]]);
  const [[visit,last]] = read()[0].blocks[0].sessions;
  assert.equal(visit.last-visit.t,5600);
  assert.equal(last.app,'home');
  assert.deepEqual(visit.views.map(v=>v.at-visit.t),[50,5410]);
  assert.equal(visit.views[0].bundle,'fixture');
  assert.equal(visit.views[0].file,join('virtual','one','block','trees','screen.json'));
  assert.doesNotMatch(JSON.stringify(visit),/fixture|screen\.json/);
  assert.equal(read({bridgeMs:4999})[0].blocks[0].sessions.length,2);
});

test('桌面诊断只跳过桌面，锁屏、熄屏、异常前台始终切段',t => {
  const read=fixture(t,[[['one','block'],[
    app(0),front(1,'home'),app(2),front(3,'locked'),front(4,'home'),app(5),front(6,'screen_off'),
    app(7),front(8,'unavailable'),app(9),front(10,'app'),app(11)
  ]]]);
  const lengths = options => read(options)[0].blocks[0].sessions.map(s=>s.length);
  assert.deepEqual(lengths(),[3,2,1,1,1]);
  assert.deepEqual(lengths({appsOnly:true}),[1,1,1,1,1]);
});

test('失败、缺失、链接和越界文件均不可用，不读取页面内容',t => {
  const read=fixture(t,[[['one','block'],[app(10),app(90)],[
    ...['../screen.json','..\\secret.json','/file.json','C:/file.json','trees/link.json','missing.json',
      'trees/../screen.json',null].map(name=>page(12,15,name)),
    {...page(20,25),exit_code:1},{...page(30,32),error:'failed'},page(50,40),page(75,95),page(85,90)
  ]]]);
  const [[visit]] = read()[0].blocks[0].sessions;
  assert.deepEqual(visit.views.map(v=>v.at),[visit.t+80]);
});

test('不合法的时间或阈值不会静默改变顺序',t => {
  const read=fixture(t,[[['one','block'],[app(5),app(4)]]]);
  assert.throws(()=>read(),/单调时间/);
  assert.throws(()=>read({bridgeMs:-1}),/threshold/);
});
