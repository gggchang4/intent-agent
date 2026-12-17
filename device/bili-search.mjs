import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe,ts} from './probe.mjs';
import {videoCards} from './video-cards.mjs';
const d=connect(), query='故宫纪录片';
try {
 const o=await d.observe();
 const input=o.elements.find(e=>e.role==='TextInput'&&e.text===query);
 if(!input||o.app!==apps.bili)throw Error('搜索框不符合预期');
 const entries=o.elements.filter(e=>e.bounds[1]<o.viewport[1]*.61 && e.role==='Text' &&
  (e.text==='搜索'|| /^故宫纪录片[\u4e00-\u9fa5A-Za-z0-9]{0,10}$/.test(e.text))).map(node=>({
  node,label:node.text,op:node.text==='搜索'?'search':'suggestion',object:node.text==='搜索'?query:node.text,objectType:'视频关键词'}));
 const view=screen(o,'bili','搜索建议',entries);
 const frames=[makeFrame('usb-bili',1,view,{type:'edit',target_id:'input',label:'搜索',region:query,app_id:apps.bili,window:'bili_main',view:'search',match:'hdc_input'},ts())];
 const plan={id:'04-bili-search',title:'哔哩哔哩 · 输入后提交搜索',task:'video_watch',intent:'watch_video',
  label:'搜索',delay:1450,verification:'同一查询出现综合分类、排序控件和故宫相关视频卡片'};
 const {after}=await probe(d,view,frames,plan,o=>o.app===apps.bili&&
   [query,'综合','播放多'].every(label=>o.elements.some(e=>e.text===label))&&
   videoCards(o).some(node=>/故宫|博物院/.test(node.text)),1300);
 console.log('视频卡片数量',videoCards(after).length);
}finally{d.close()}
