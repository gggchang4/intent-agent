import assert from 'node:assert/strict';
import test from 'node:test';
import {replay,rerank,semanticReport} from './semantic-path.mjs';

const event=(app,t,s=0,y='general')=>({app,t,s,y});
const train=[{events:['a','b','c','a'].map((app,t)=>event(app,t))}];
function stub(observed=[],label='general'){
  return {openUser:()=>({
    advance(o){
      observed.push(o);
      return {current:[{label,score:1}]};
    }
  })};
}
function evaluate(events,sources=train,intents=stub()){
  return replay(sources,[{events,user:'held'}],intents);
}

test('Only completed observations enter the stream. Scores freeze on app entry.',()=>{
  const observed=[];
  const eventAt=(app,t)=>({app,s:0,t,
    get y(){throw Error('observed held-out label')},
    get context(){throw Error('observed scenario')}
  });
  const [first]=evaluate([eventAt('a',1),eventAt('a',2),eventAt('b',3)],train,stub(observed));
  const [other]=evaluate([eventAt('a',1),eventAt('c',7)]);
  assert.deepEqual(observed,[{app:'a',t:1,s:0},{app:'a',t:2,s:0},{app:'b',t:3,s:0}]);
  assert.equal(first.gap,2);
  assert.equal(first.y,'b');
  for(const key of ['base','control','semantic'])assert.deepEqual(first[key],other[key]);
});

test('Unseen targets count as misses. Sessions and consecutive repeats have no cross-boundary targets.',()=>{
  const rows=evaluate(['a','b','a','c','c','b','d','a'].map((app,t)=>event(app,t,t>=5?1:0)));
  assert.deepEqual(rows.map(r=>[r.y,r.third]),[
    ['b',false],['a',false],['c',true],['d',false],['a',true]
  ]);
  assert.equal(rows[3].covered,false);
  for(const key of ['base','control','semantic'])assert(!rows[3][key].includes('d'));
  assert.deepEqual(rows[4].base,rows[4].semantic);
});

test('Matched semantic arm uses the first source label and no later repeated label in training',()=>{
  const sources=Array.from({length:80},(_,i)=>{
    const b=i%2===0;
    return {events:[event('a',1,0,b?'left':'right'),event('a',2,0,b?'right':'left'),event(b?'b':'c',3)]};
  });
  const replayWith=label=>evaluate([event('a',1),event('b',2)],sources,stub([],label))[0];
  const left=replayWith('left'),right=replayWith('right');
  assert.deepEqual(left.control,right.control);
  assert.deepEqual(left.base,right.base);
  assert.equal(left.semantic[0],'b');
  assert.equal(right.semantic[0],'c');
});

test('Unknown class and truncated posterior mass back off to the matched control',()=>{
  const destinations=[{app_id:'a',score:.7},{app_id:'b',score:.3}];
  const hist={n:50,counts:new Map([['b',50]])};
  const row={all:{n:100,counts:new Map([['a',50],['b',50]])},classes:new Map([['known',hist]])};
  for(const current of [[],[{label:'other',score:1}],[{label:'known',score:.01}]]){
    const {semantic,control}=rerank(destinations,row,current);
    assert.deepEqual(semantic,control);
  }
  assert.equal(rerank(destinations,row,[{label:'known',score:1}]).semantic[0],'b');
  assert.throws(()=>semanticReport('lsapp'),/Unknown task/);
});
