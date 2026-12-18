// Authored counterfactuals. The expected foreground follows the expressed
// plan and the available routes. It is not an observed transition.
const apps={
  a1:['群聊与私信','message','share'],
  a2:['邮件收件箱','message','share'],
  a3:['清单笔记','edit'],
  a4:['网页浏览器','search'],
  a5:['系统图库','media','share'],
  a6:['快递助手','search'],
  a7:['文件预览','other'],
  a8:['商城','search'],
  a9:['路线导航','navigation'],
  b1:['系统拨号','call'],
  b2:['钱包收银台','payment'],
  b3:['视频会议客户端','meeting'],
  b4:['专业修图工具','edit'],
  b5:['影音播放器','media'],
  b6:['文档编辑器','edit'],
  b7:['录音机','media']
};

// Group metadata and labels stay outside the frames. All alternatives in a
// group have the same foreground pair, clock, candidates and unselected UI.
const groups=[
  ['venue','a1','球友群 · 我发的消息','a4','山谷球馆 · 场地信息',
    ['调用车载导航','拨打前台座机','复制门牌号'],[
      ['a9','我在路上，打开球馆卡片就让它带我开到正门。'],
      ['a1','我查到门牌号就退回这个群，把数字发给大家。'],
      ['b1','进去就从卡片上给前台打过去，问问今晚有没有空场。']
    ]],
  ['seminar','a2','研讨会往来邮件 · 我的回复','a4','研讨会邀请 · 线上会场仅支持外部客户端',
    ['从链接入会','复制邀请编号','查看议题'],[
      ['a2','我核实邀请编号就返回这封信，在原邮件里补上编号。'],
      ['b3','我从邀请页的链接直接接入讨论，轮到我发言了。'],
      ['b3','我不点邀请链接，看到编号后先回主屏，再从快捷图标手动入会。']
    ]],
  ['parcel','a1','合租群 · 我发的消息','a6','包裹到付 · 待签收 · 有配送员联系方式',
    ['唤起外部收银台','呼叫配送员','复制运单号'],[
      ['b2','运费我来出，打开运单我就直接结清这笔到付款。'],
      ['b1','别急着付，我从运单上的号码直接打给小哥改送达时间。'],
      ['a1','我把单号抄下来，退回咱们这儿贴到群里。']
    ]],
  ['portrait','a1','摄影小组 · 我发的消息','a5','人像原片 · 预览模式 · 本页不可修改',
    ['用外部图片工具打开','复制原图链接','查看拍摄参数'],[
      ['b4','我看完参数要先回到手机主屏，从小组件打开修图工具。'],
      ['a1','我取到原图链接就退回咱们这个讨论组，贴在这里。'],
      ['b4','我直接从预览页转到外部工具把背景抠掉，之后再发成品。']
    ]],
  ['contract','a2','合同往来 · 我的回复草稿','a7','租赁合同草案 · 只读文档 · 附签约地点',
    ['在外部应用修订文档','复制条款','调用外部路线规划'],[
      ['b6','我看见合同就直接切到修订模式，改正文里的租期。'],
      ['a9','租期没问题，我要从合同里的地点入口直接查到签约处的走法。'],
      ['a2','我摘下违约条款，就返回这封没写完的信，补上原文。']
    ]],
  ['lecture','a3','复习计划 · 我写的下一步','a4','课程资料页 · 回放需用外部播放器',
    ['播放整节回放','复制本节索引','查看讲义目录'],[
      ['a3','从资料页取到本节索引就返回这份计划，把出处填好。'],
      ['a7','不从网页播放，先退到主屏，再用文件预览打开已下载的讲义。'],
      ['b5','从本页直接打开完整录像，听完老师对第二题的讲解。']
    ]],
  ['pickup','a3','采购清单 · 我的待办','a8','已预留咖啡豆 · 自提订单 · 尾款未付',
    ['外部钱包结算','在地图中打开自提点','复制提货码'],[
      ['a9','已约好到店付款，现在从订单上的自提点直接查骑行路线。'],
      ['b2','先付尾款，打开订单就从结算按钮把余款付清。'],
      ['a3','取到提货码就返回前面那张采购单，把码记在咖啡豆旁边。']
    ]],
  ['interview','a1','采访小组 · 我发的消息','a7','采访安排 · 远程访谈资料包',
    ['呼叫受访者手机','客户端入会','复制访谈提纲'],[
      ['b1','对方只有语音通话方便，我直接从资料包拨他的手机号。'],
      ['b3','大家都在线上等了，我直接用资料里的入口进视频房间。'],
      ['b7','我先不联系他，打开资料核对时间后要回到手机主屏，打开录音机。']
    ]],
  ['soundtrack','a2','配乐审稿 · 我的回复','a4','配乐样片 · 外部试听与付费授权',
    ['外部播放整曲','开启钱包购买许可','复制样片编号'],[
      ['b5','我会先退出到主屏，再去打开桌面上的离线曲库，比对旧版。'],
      ['b5','我现在只从样片页直接听完整首曲子，先不买。'],
      ['b2','试听过了，我直接从样片页把这首曲子的商用许可费付掉。']
    ]]
];

function frame(app,seq,page,buttons=[]){
  const time=Date.UTC(2026,0,12,8,0,5*(seq-1));
  const targets=Object.fromEntries(buttons.map((label,i)=>['k'+i,{label,actions:['tap']}]));
  return {schema_version:1,session:'sample',seq,revision:0,kind:'state_change',action:null,
    event_at:new Date(time).toISOString(),available_at:new Date(time+100).toISOString(),
    context:{foreground_app_id:app},system_actions:['back','switch_app'],
    current_view:{app_id:app,app:apps[app][0],app_build:'fixture-1',window:'w',id:'v'+seq,
      page,entities:{},targets}};
}

export function cases(){
  return groups.flatMap(([pair,source,origin,current,page,buttons,plans])=>
    plans.map(([expected,request])=>({
      pair,expected,frames:[frame(source,1,origin+'「'+request+'」'),frame(current,2,page,buttons)],
      installedApps:Object.keys(apps),
      appProfiles:Object.fromEntries(Object.entries(apps).map(([id,[name,...capabilities]])=>
        [id,{name,capabilities}]))
    })));
}
