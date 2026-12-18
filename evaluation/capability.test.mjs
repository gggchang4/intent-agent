import test from 'node:test';
import assert from 'node:assert/strict';
import {item,framesFor} from './capability-midpoint.mjs';
import {classify,paired,factScore} from './capability-score.mjs';

const row={seq:1,user:'owner',N:5,steps:['On list, tap textbox, to infer intent','type query, to buy product'],
  rawActions:['CLICK[1,2]','TYPE[text]'],goal:'do not include',category:'hidden',app:'unknown destination'};

test('Only the observed half is visible. Task label, inferred purpose, clock and owner cannot change a request',()=>{
  const {frames,key}=item('act2',row);
  assert.deepEqual(frames.map(f=>f.action.label),['On list, tap textbox','type query']);
  const other={...row,user:'someone',t:123,goal:'unrelated',category:'other',app:'future',
    steps:row.steps.map(s=>s.split(', to ')[0]+', to new task')};
  assert.equal(item('act2',other,false).key,key);
  assert.notEqual(item('act2',{...row,steps:['different, to infer',row.steps[1]]}).key,key);
  assert.throws(()=>item('act2',{...row,N:1}));
  assert.throws(()=>item('act2',{...row,N:6}));
  assert.throws(()=>item('act2',{...row,rawActions:row.rawActions.slice(1)}));
});
test('Action-only observations do not synthesize a receipt, foreground or page',()=>{
  const [f]=framesFor('finger',{steps:['输入「示例」'],rawActions:['type'],N:2},'u','s',true);
  assert.equal(f.action.type,'edit');
  assert.equal(f.current_view,null);
  assert.equal(f.context.foreground_app_id,undefined);
  assert.throws(()=>framesFor('finger',{steps:['foo'],rawActions:['unknown'],N:2},'u','s',true));
});
test('An abstention is a miss. A predicted-only class cannot change the reference denominator',()=>{
  const rows=[{label:'a',intent:'a',off:null},{label:'a',intent:null,off:'a'},
    {label:'b',intent:'a',off:'b'},{label:'b',intent:'other',off:'other'}];
  const result=classify(rows,'label','intent');
  assert.equal(result.macro_f1,25);
  assert.deepEqual(result.classes.a,{support:2,tp:1,fn:1,fp:1,f1:50});
  assert.equal(result.classes.b.fn,2);
  assert.equal(paired(rows).gain,1);
  assert.equal(paired(rows).loss,2);
  assert.equal(paired([]).gain_pp,null);
});
test('Fact matching is one to one within each sample and micro across samples',()=>{
  const examples=[{facts:[['search','query'],['search','extra']]},{facts:[['extra'],[]]},{facts:[[],[]]}];
  const result=factScore(examples);
  assert.deepEqual([result.tp,result.fp,result.fn,result.micro_f1],[1,1,2,40]);
  assert.equal(factScore([{facts:[[],[]]}]).micro_f1,null);
  assert.throws(()=>factScore([{facts:[['a','a'],['a']]}]));
});
