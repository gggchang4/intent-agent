export {owner} from '../memory/plan.mjs';
export const directory=new URL('records/',import.meta.url);
// 仅用于驱动设备和评测，预测入口不接收这里的标签。
const video=[
 ['沙漠纪录片','stable','播放多'],
 ['本周科技新闻','cue','新发布'],
 ['极地纪录片','return','播放多'],
 ['古城纪录片','shift','新发布'],
 ['鲸鱼纪录片','shift','新发布'],
 ['湿地纪录片','shift','新发布'],
 ['地球纪录片','shift','新发布'],
 ['播放量过亿的音乐','cue','播放多']
];
const map=[
 ['圆明园遗址公园','stable','高级筛选'],
 ['北京大学','exception','耗时最短'],
 ['清华大学','return','高级筛选'],
 ['北京南站','shift','耗时最短'],
 ['北京西站','shift','耗时最短'],
 ['北京站','shift','耗时最短'],
 ['北京北站','shift','耗时最短'],
 ['北京科技大学','return','高级筛选']
];
export const plan=Object.entries({video,map}).flatMap(([group,items])=>items.map(([query,phase,label],idx)=>
  ({id:'f-'+group+'-'+(idx+1),group,query,phase,label})));

// 备选补丁单独验证，首轮 16 条的预测、记忆及分母保持冻结。
export const followup=[
 ['雨林纪录片','播放多'],['雪山纪录片','新发布'],['古建筑纪录片','播放多'],
 ['珊瑚纪录片','弹幕多'],['太阳系纪录片','新发布'],['今日科学新闻','新发布']
].map(([query,label],idx)=>({id:'check-'+(idx+1),group:'video',phase:'followup',query,label}));
