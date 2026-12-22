# V10 配对评测约定

在改动 demo 前固定。对照为 7a08db6、8988430、当前实现。只把当时可见的 frames 和可选目录交给 predict，每个前缀轮换执行顺序，单进程串行、模型温度 0、请求上限 15 秒。单独的开发样本不计入验收。模型不会看到评分键、样本 ID、后缀或未来应用。禁止用验收输出继续调参后在同一批上宣称独立增益。

- Act2 OOD 从公开缓存按可见输入去重，用完整样本行的固定散列排序，每应用最多两个中点（散列包含标签，模型只见操作前缀），64 条，35 个应用。保留动作、动作所在的旧页面与点击短标签，去掉输入文本、动作目的和任务描述。应用来自前缀包名。固定五个动作候选，测下一次实际动作类型 Top1、Top3、覆盖、及时 Top1，参照全猜点击。无法据此判断当前页面具体控件和最终目的。该数据集过去参与过实验，OOD 不等于模型从未见过应用。
- 合成集 12 个独立情境，96 条无指令前缀。每组包括陌生对象与不透明控件、跨应用接续、加入滑动与刷新、同名对象引用反事实，各两条。按场景分组，每个分片 24 条。未见指相对本项目及个人轨迹。记录唯一首选目的动词、候选动词覆盖、行为类别、首选控件及前三、同时答对一对、错误强支持与拒答。目标和下一步为脚本假设，无法替代真实自述。目标应用只在脚本明确切换且目录含该应用时计分。仅目录可用不等于会切换。
- 延迟无可靠真实操作间隔，统一报告 1500 ms 模拟预算下及时命中，再给出 1000/3000 ms 敏感性。失败和迟到都保留在分母。对照覆盖率、回答精度、配对改对改错、分组重采样区间、P50/P95、token 用量。Agent2 须按最新帧接受完整结果。合成与公开样本分别报告。
- LSApp 单独在本地比较条件预测。每位用户最后最多 10 个可观察到同会话下一次切换的截点，历史只含过去完整会话，每次最多 256 条。首选、前三、候选缺失、返回、第三应用、无来源和首次见目标单列。用去掉历史作对照。不能把会话终止当作用户停留。未识别的意图和时间不从真值补入。
- 离线单元、旧提案回放与错误注入另列。公开样本、合成样本和模拟输入不合并成单一准确率。

输入及评分键 SHA-256

```
public     ba040849679f6313d2c3e2ccc5916b49c5088a0e30b045585bba4f68aed8b4e7
synthetic  13d9421f6e0fe9f09e66ce65917a5084df071d5c933ec1617493f90bfa306609
```

## 追加对照

在 d5d197d 冻结运行时代码之后，补充三个单独报告的对照。均不参与参数选择。

- 同名对象分片另跑 24 次 V10，在模型边界去掉 acted、shown、ref、thread、change、conversation_ref、progress。其余观察、接口、预算和本地校验保留。只测展示这些证据的增量。
- 在查看预测前，人工对 Act2 终点任务说明作了动词投影，见 [objectives.mjs](objectives.mjs)。无明确终点或组合语义难以可靠归一的行不计分。此项为探索性指标，不能代表自然用户意图。
- 缓存清单显示 Act2 OOD 中 1660/1661 行的完整图像帧序列在 ID 中也有出现。另用 [AMEX 固定版元数据](https://huggingface.co/datasets/Yuxiang007/AMEX/tree/17196b29c88dd48a7fb90ef9131bc5c7bf39f26e) 排除与 Act2 两个集合共享任一图像的 707 条轨迹，并排除这些轨迹、Act2 元数据中出现过的所有包名。只取完成任务的非终止步中点，保留截点前最近一个应用内连续 3 至 32 步。输入只有包名、手势和九宫格位置，使用与 Act2 相同的固定动作菜单。去重后按纯输入哈希顺序每应用最多六条，12 个应用共 45 条。计分为动作类型，另列始终猜点击。评测集 SHA-256 为 `7e2badb50dc42846fdbe468f88aa4489a8b5c3f367354f43b69069f40b0d7252`。

## 首轮后的验证

- 合成集上增加两项诊断。V9 仅将最终控件 ID 改为短编号。V10 仅保留最后一帧，每对输入相同，只调用一次并用于两个不同脚本。诊断用于定位，不重新定义首轮指标。
- V10 首轮低信息动作预测回退后，使用 AMEX 中排除 Act2 共享帧及首轮全部应用后的 466 条独立开发轨迹，按应用留一比较常见动作、重复上一步、前缀频率、一阶转移，以决定低信息条件下的基线。没有将动作计数表写入引擎。
- 另用仓库缓存的 [PersonalAlign 操作序列](https://github.com/iLearn-Lab/ACL26-PersonalAlign/tree/fa299488c031b9aa861f801756305c3376ef1c48/data/personal_execution) 验证。移除启动、等待和终止信号，保留点击、滚动、输入、返回、长按、桌面、最近应用。按中点至少 3 个动作、每用户最多一条、按可见输入哈希选取，全局去重。只传匿名应用编号、操作类型及七项固定菜单。共 61 人、36 个应用，SHA-256 为 `14e44c85fc3ed70308fab512c525620fabba0d8b42de3b7a576c6d52fa3f04b5`。此库与先前项目用过的 FingerTip 有关联，只作为本次手势方案的独立验证，不能证明通用语义迁移。
- 此项固定比较 V9、首轮 V10 和加入前缀先验后的候选，另列固定点击和重复上一步。只在缺少语义绑定且当前任务可见动作中某类型严格过半、出现至少两次且当前唯一可选时启用。候选必须超过首轮 V10 且不低于 V9，才能用于这类输入。前两组公开样本用于事后复测，不再视作候选的独立验收集。若条件不满足，保留结果并回退。
- 验证结论为候选 30/61，首轮 V10 为 20/61，V9 为 32/61。未达到采用条件。已移除手势回退，仅保留对象键统一和匿名手势不生成挂起任务的修正。验证日志中的 `final` 是候选 6600f35，评分输出明确标为 `candidate`。四组重新运行均属于事后复测，另列计分，不替换首轮结果。

## 独立控件验证

前三项公开材料不足以独立检验具体控件。运行时固定为 89fc257，取 Google [AndroidControl](https://github.com/google-research/google-research/blob/master/android_control/README.md) 第 0 分片前 160 条完整人类演示，最多流式读取前 640 MiB。与先前所有数据源分开。仅保留系统动作类型、点击位置和可见可点击的应用节点的几何、资源键短名或控件类名，不读任务描述、输入文本、步骤指令、节点文字和图片。每条轨迹在至少两个可见动作之后，按时间选第一个下一步是点击且当前有 2–40 个选项的截点。每应用最多 3 条，最多 80 条。以动作前的界面为准，不因定位成败更换截点。用包含点击坐标的最小面积节点作代理真值，最小者并列或无匹配计缺失。报告全量分母、可匹配分母、Top1、Top3、1500 ms 及时命中、覆盖、随机与固定首项、按应用成组重采样，以及与先前应用不重叠的子集。首轮比较 V9 和最终 V10，候选次序和预算一致。此处测已知下一步为点击时的选择，不测点击发生概率。测试冻结后不得据此调参。

### 冻结补充对照

89fc257 在早先 19 条已知回归脚本上后续任务及转移为 0/10，低信息轨迹也退化，故另做一次通用模型输入输出契约修正。AndroidControl 推理尚未运行，在盲测中加入该修正，与 7a08db6、89fc257 轮换比较。仍按上面约定计分。另从同一批演示按事件中点抽取手势，剔除启动及等待，去除输入文本和包名，至少三步历史，按输入去重，每应用最多 3 条，最多 80 条。采用与 61 人留出集相同的固定手势菜单。该切片与控件试验部分同源，单独报告。两项以 V9 为参照，若修正未能同时在及时控件命中和手势命中上达到 V9，保留不建议直接切换默认生产版本的结论。严禁按测出的应用、对象或动作路径补规则。

已验证脱敏提取结果 SHA-256 为 `435ecb7ab00ac50202a793cb9073a1d994cbb9d400910c1f56d845404f8d85da`。控件任务按原始树顺序，去除重复输入后 80 条，64 款应用，散列 `8296d3bc500be2a5167c70b7f3b6c89c2a34468e9f22446ad2c94425b374d18f`。手势任务 47 条，41 款应用，散列 `76ac88c3e17fbde44f00245f9adc7d2e11e65d63620b93144f0dd9a3c795f083`。未见子集只按包名排除 Act2 与本地 AMEX 原始元数据。先前手势试验中的 `final` 固定指向候选 6600f35，其余复测的 `final` 固定指向 89fc257。契约修正单独标为 `release`，修正后在原有样本上的结果仍是复测。

### 补充诊断

看到盲测控件结果后，在同一冻结版本、同一 80 个页面上额外运行只保留当前界面和前台、不保留任何历史动作的对照。比较全前缀能否超过只看控件的预测。此为事后诊断，不替代盲测。另用原开发集的 24 个能力目录反例检查误改首选（缺提供方、多个提供方、本地可满足、已有待恢复工作）。结果不再用于算法选择。

### 终点目标补充标注

AndroidControl 控件计分结束后，另行读取同一批演示的终点说明。仅已知上文的聚合控件结果，标注前未查看逐条预测动词。固定按控件集顺序描述明确的最终行为，最多接受两个同义或等价动词。不按前缀中的中间手段评分，账号设置类目标以改变设置为终点，保存与创建区分。无法映射、过于宽泛或冲突的复合目标留空，`other` 不当万能匹配。只做一次独立于运行时的标注，在查看分数之前冻结。此为单人事后探索，不代表用户在截点当时的唯一动机。目标原文不进入引擎或仓库。

## 如何复核

Node.js 24，仓库根目录运行。离线回归不依赖模型或评测缓存。以下第二条测试命令专门检查协议变化，按旧约定会有 16 项不符，详见[评测报告](report.md)。

```powershell
node --test
$old = git ls-tree --name-only -r 7a08db6 tests | Where-Object { $_.EndsWith('.test.mjs') }
node --import ./evaluation/legacy-suite.mjs --test $old
```

### 有本地缓存时

原始数据、逐条日志和旧引擎副本均在被忽略的 `evaluation/cache/`。汇总只读本地数据。计分会检查输入散列、样本标识、分组、评分键和完整性。脚本以应用、情境或用户为单位重采样 5,000 次，报告配对差的百分位区间。手势任务按操作类型评分，控件任务按 Android 节点 ID 或脚本中唯一的可见标签评分。

```powershell
node evaluation/score.mjs --initial
node evaluation/score.mjs --blind
node evaluation/score.mjs --release
node evaluation/score.mjs --release --csv
node evaluation/fixtures.mjs
node evaluation/requests.mjs
node evaluation/requests.mjs --cached --baseline
node evaluation/requests.mjs --cached --release
node evaluation/switches.mjs
node evaluation/motor-development.mjs
```

### 从源数据重新跑

1. 使用本仓库的 Node 24 和 PowerShell 7。运行 `git archive` 只导出旧运行时，无需切换分支。线上结果以本分支 b1fa15b 的 `demo/` 为准。
2. 输入缓存需另备。数据来源为 [Act2Intention](https://github.com/npuNancy/Act2Intention/tree/a6cc115a3bc8b0a15a328a2a6d9f1be66b6a4e2f/data/trajectory/test)、上面固定的 AMEX 和 PersonalAlign，以及 [LSApp](https://github.com/aliannejadi/LSApp/tree/c001713b5c9f56069d48ecb3128da53f0fdd9534)。清洗脚本见旧提交 `15f2c31` 的 `evaluation/prepare.py`、`evaluation/capability-act2.py` 和 `evaluation/androidintent.py`。本轮使用 `cache/lsapp.jsonl`、`cache/androidintent.jsonl`、`cache/capability/act2/{id,ood,midpoints.jsonl,amex-instruction.zip}`。请求专项另依赖本地历史审计包 `cache/request-evidence-20261222/`，缺失时无法还原那批模型提案。AndroidControl 由本分支脚本流式读取 [Google 公开分片](https://storage.googleapis.com/gresearch/android_control/android_control-00000-of-00020)，仅落盘脱敏节点和操作。
3. 在线部分使用本地 `.env`，会调用已配置模型并产生用量。已完成的同名日志会复用。独立重跑请另用干净的评测目录并保留原始记录。即使温度为 0，服务端模型变化、输出波动和网络延迟也会影响结果。

```powershell
$cache = 'evaluation/cache/trajectory-v10'
$null = New-Item -Force -ItemType Directory -Path $cache
foreach ($ref in '7a08db6','8988430','d5d197d','6600f35','89fc257','b1fa15b') {
  git archive --format=zip -o "$cache/$ref.zip" $ref demo
  Expand-Archive -LiteralPath "$cache/$ref.zip" -DestinationPath "$cache/$ref" -Force
}
& ./evaluation/amex.ps1
node evaluation/android.mjs
node --env-file=.env evaluation/compare.mjs synthetic formal-synthetic v9 direct v10 no_identity
foreach ($s in 'public','amex') {
  node --env-file=.env evaluation/compare.mjs $s "formal-$s" v9 direct v10
}
node --env-file=.env evaluation/compare.mjs synthetic formal-diagnostics last v9_keys
node --env-file=.env evaluation/compare.mjs users validation-users v9 v10 final
foreach ($s in 'tree','primitive') {
  node --env-file=.env evaluation/compare.mjs $s "blind-$s" v9 final release
}
foreach ($s in 'synthetic','public','amex','users') {
  node --env-file=.env evaluation/compare.mjs $s "recheck-$s" final
  node --env-file=.env evaluation/compare.mjs $s "release-$s" release
}
node --env-file=.env evaluation/compare.mjs tree ablation-tree view_only
node --env-file=.env evaluation/compare.mjs controls directory-release release
node --env-file=.env evaluation/fixtures.mjs --live
node --env-file=.env evaluation/requests.mjs --live
node --env-file=.env evaluation/requests.mjs --live --baseline
node --env-file=.env evaluation/requests.mjs --live --recheck
node --env-file=.env evaluation/requests.mjs --live --release
```
