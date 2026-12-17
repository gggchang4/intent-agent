// 在采集前固定操作。只供 HDC 驱动与评分使用。
// 最后一站最初输入“北京植物园”，高德返回“国家植物园”。尚未发起预测，按页面标准名重新输入。
const places=['天坛公园','北海公园','景山公园','天安门广场','国家体育场','北京动物园','国家植物园'];
const topics=['海洋纪录片','恐龙纪录片','森林纪录片','南极纪录片','火山纪录片','熊猫纪录片','航天纪录片'];
export const plan=[...places.map((query,i)=>({group:'map',query,i})),...topics.map((query,i)=>({group:'video',query,i}))]
  .map(({group,query,i})=>({id:group+'-'+(i+1),group,query,split:i<3?'learn':'test',
    variant:i===5?'exception':'routine',label:group==='map'?(i===5?'耗时最短':'高级筛选'):(i===5?'新发布':'播放多')}));
export const owner='simulated-phone-habits-01';
export const directory=new URL('records/',import.meta.url);
