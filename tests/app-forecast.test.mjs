import test from 'node:test';
import assert from 'node:assert/strict';
import { appFeatures } from '../demo/forecast/application.mjs';
import { appForecast } from '../evaluation/forecast-baseline.mjs';

const event=(app,t,s='phone')=>({app,t,s});
const run=(stream,apps)=>Array.from(apps,(app,i)=>stream.advance(event(app,i*500))).at(-1);
const ids=out=>out.destinations.map(c=>c.app_id);

test('前台回调隔离观测副本，保留会话边界和首次进入时刻',()=>{
  const model=appFeatures(),observed=[];
  const stream=model.openUser({},visit=>{
    observed.push([visit.app,visit.from,visit.gap]);
    visit.app='mutated';
    visit.path='mutated';
  });
  const events=[event('A',1),event('A',3),event('B',5),event('B',6,'other'),event('C',8,'other')];
  assert.deepEqual(stream.prime(events),model.openUser().prime(events));
  assert.deepEqual(observed,[['A',null,0],['B','A',4],['B',null,0],['C','B',2]]);
  for(const s of [' ',1.5])assert.throws(()=>stream.advance(event('D',9,s)),/Invalid app observation/);
  assert.equal(observed.length,4);
});

test('冷启动不编造应用，入口只读取 app、t、s，观测结束前也可输出',()=>{
  const user=appForecast().openUser();
  const input={...event('demo.maps',1000),get y(){throw Error('label leak')},
    get context(){throw Error('context leak')},get next(){throw Error('future leak')}};
  assert.deepEqual(user.advance(input),{
    current_app_id:'demo.maps',recent_app_ids:['demo.maps'],destinations:[],outside:null
  });
  const result=user.advance(event('demo.chat',2000));
  assert.deepEqual(result.destinations,[{app_id:'demo.maps',score:1}]);
  assert.equal(result.outside,null);
});

test('完整候选按条件权重排序，尊重安装清单，首屏允许没有集合外候选',()=>{
  const model=appForecast([{events:[event('private',1),event('demo.cart',2)]}]);
  const installedApps=['demo.cart','demo.mail','demo.chat','demo.chat','demo.maps'];
  const user=model.openUser({installedApps});
  installedApps.push('late');
  const out=user.advance(event('demo.mail',10));
  assert.deepEqual(ids(out).sort(),['demo.cart','demo.chat','demo.maps']);
  assert.ok(Math.abs(out.destinations.reduce((n,c)=>n+c.score,0)-1)<1e-12);
  assert.ok(out.destinations.every((c,i,a)=>c.score>0&&(!i||a[i-1].score>=c.score)));
  assert.ok(!out.recent_app_ids.includes(out.outside.app_id));
  assert.deepEqual(model.openUser({installedApps:[]}).advance(event('app',1)).destinations,[]);
  assert.throws(()=>model.openUser({installedApps:['']}),/Invalid/);
});

test('重复前台观测不增频、不建自环，拒绝逆序输入且不污染下一次结果',()=>{
  const model=appForecast(),u=model.openUser(),reference=model.openUser();
  for(const stream of [u,reference])run(stream,'ABC');
  const before=u.advance(event('C',1000));
  assert.deepEqual(u.advance(event('C',1500)),before);
  for(const bad of [event('A',1500),event('A',1100),event('A',NaN),event('',1600),event('A',1800,null),event('A',1800,'')]){
    assert.throws(()=>u.advance(bad));
  }
  assert.deepEqual(u.advance(event('A',2000)),reference.advance(event('A',2000)));
});

test('会话断开后保留个人频次与近期集合，不跨会话或跨人形成转移',()=>{
  const model=appForecast(),u=model.openUser();
  run(u,'ABC');
  const cross=u.advance(event('D',2000,'other'));
  assert.deepEqual(cross.recent_app_ids,['D','C','B']);
  assert.deepEqual(cross.outside,{app_id:'A',score:1});
  cross.recent_app_ids.splice(0);
  cross.destinations[0].app_id='unknown';
  assert.deepEqual(u.advance(event('E',3000,'other')).recent_app_ids,['E','D','C']);
  assert.deepEqual(model.openUser().advance(event('A',1)).destinations,[]);

  const a=[event('A',1)],b=[event('B',2,'two'),event('C',3,'two')];
  const split=appForecast([{events:[...a,...b]}]);
  const separate=appForecast([{events:a},{events:b}]);
  assert.deepEqual(run(split.openUser(),'A'),run(separate.openUser(),'A'));
});

test('已验证路径可以胜过立即返回，集合外提名不受普通前三排序限制',()=>{
  const route=run(appForecast().openUser(),'ABC'.repeat(16)+'AB');
  assert.deepEqual(route.recent_app_ids,['B','A','C']);
  assert.deepEqual(ids(route),['C','A']);
  const extra=run(appForecast().openUser(),'CABADABCEFGC');
  const outside=ids(extra).filter(app=>!extra.recent_app_ids.includes(app));
  assert.notEqual(extra.outside.app_id,outside[0]);
  assert.ok(outside.includes(extra.outside.app_id));
  assert.ok(extra.outside.score>0&&extra.outside.score<1);
});

test('批量回填与逐条前台观测的末次排名、额外候选和后续预测一致',()=>{
  const events=Array.from('AABCABCDDABXBBBCEA',(app,i)=>({
    ...event(app,i*3_600_000,Math.floor(i/6)),get y(){throw Error('label leak')}
  }));
  for(const model of [appForecast(),appForecast([{events}])]){
    for(const opts of [undefined,{installedApps:['A','B','C','D','E','F']}]){
      const live=model.openUser(opts),batch=model.openUser(opts),whole=model.openUser(opts);
      assert.equal(batch.prime([]),null);
      let expected;
      for(const part of [events.slice(0,1),events.slice(1,9),events.slice(9)]){
        for(const input of part)expected=live.advance(input);
        assert.deepEqual(batch.prime(part),expected);
      }
      assert.deepEqual(whole.prime(events),expected);
      assert.equal(whole.prime([]),null);
      for(const next of [event('D',70_000_000,2),event('A',80_000_000,3)]){
        expected=live.advance(next);
        assert.deepEqual(batch.advance(next),expected);
        assert.deepEqual(whole.advance(next),expected);
      }
    }
  }
});

test('批量回填和单步使用相同的时序校验，非法帧之后的记录不写入',()=>{
  const batch=appForecast().openUser(),live=appForecast().openUser();
  assert.throws(()=>batch.prime(null),/array/);
  const first=event('A',20);
  assert.throws(()=>batch.prime([first,event('B',10),event('C',30)]),/Unordered/);
  live.advance(first);
  const next=event('D',40);
  assert.deepEqual(batch.advance(next),live.advance(next));
});

test('桌面、短浮层不计候选、历史、外部提名和独立起点，跨桌面重复访问保留首次时间',()=>{
  const raw=['home','A','system_overlay','home','A','B','home','C','A'];
  const events=raw.map((id,i)=>event(id,i*1000));
  const projected=[1,5,7,8].map(i=>events[i]);
  const catalog=['home','com.ohos.sceneboard','system_overlay','locked',' A ','B','C','D'];
  const model=appForecast([{events}]),online=model.openUser({installedApps:catalog});
  const reference=appForecast([{events:projected}]).openUser({installedApps:['A','B','C','D']});
  assert.equal(online.advance(events[0]),null);
  const first=online.advance(events[1]);
  assert.equal(online.prime(events.slice(2,4)),null);
  assert.deepEqual(online.advance(events[4]),first);
  const actual=online.prime(events.slice(5));
  assert.deepEqual(actual,reference.prime(projected));
  assert.deepEqual(actual.outside,{app_id:'D',score:1});
  assert.deepEqual(model.openUser().prime(events),appForecast([{events:projected}]).openUser().prime(projected));
});

test('锁屏后重用会话 ID 也应切断路径和同会话特征',()=>{
  const user=appFeatures().openUser();
  const output=user.prime([event('A',1),event('locked',2),event('B',3)]);
  const reference=appFeatures().openUser().prime([event('A',1),event('B',3,'new')]);
  assert.deepEqual(output,reference);
});
