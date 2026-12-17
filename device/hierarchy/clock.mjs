import assert from 'node:assert/strict';
import {apps} from '../bridge.mjs';
import {screen} from '../probe.mjs';

const labels=['闹钟','世界时钟','秒表','计时器'];

export function clockPage(o){
  if(o.app!==apps.clock)return null;
  const match=re=>o.elements.some(e=>re.test(e.node_id??''));
  if(match(/^alarmWatch$/))return '闹钟';
  if(match(/stopWatch|secWatch|chronograph/i)||o.elements.some(e=>e.text==='计次'||/^00:00[.:]00/.test(e.text)))return '秒表';
  if(match(/timer|countDown/i)||o.elements.some(e=>e.role==='TimePicker'))return '计时器';
  if(match(/world|city/i)||o.elements.some(e=>e.text==='本地时间'))return '世界时钟';
  return null;
}

export function clockTabs(o){
  return o.elements.filter(e=>e.clickable&&labels.includes(e.text)&&e.bounds[1]>o.viewport[1]*.88);
}

export function requireClockPage(o){
  assert.equal(o.app,apps.clock);
  const page=clockPage(o);
  if(!page)throw Error('未识别时钟页面');
  return page;
}

export function clockView(o){
  const nodes=clockTabs(o);
  assert.equal(nodes.length,4);
  return screen(o,'clock',requireClockPage(o),nodes.map(node=>({
    node,label:node.text,op:'tab',object:node.text,objectType:'时钟功能'
  })));
}
