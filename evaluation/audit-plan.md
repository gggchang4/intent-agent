# V10 独立复查协议

修复前为 `6b08622`，修复后为 `b34d84e`。只改任务引用缺省时的归属和刷新期间的推理交接。没有改提示词、类别表、证据门槛或引入记忆、排序策略。既有分片 0、19 条脚本和请求审计包一律视为回归。下列规则在查看新目标和运行新预测前固定。

## 新数据和隔离

- 使用 [AndroidControl](https://github.com/google-research/google-research/blob/master/android_control/README.md) 第 1 分片，从头取前 512 条完整演示，上限 1,792 MiB 压缩流。按[官方子集](https://storage.googleapis.com/gresearch/android_control/test_subsplits.json)的 category_unseen 或 task_unseen 入选。类别子集优先，其他归入任务子集，避免重复相加。分组是相对原数据的训练集，不能保证模型预训练隔离。
- 对每段演示，取前 31 次操作中已有至少两次观测、当前应用包名已知、页面有 1 至 40 个可操作节点且下一步为可评手势的首、末两个不同截点。只收有两个截点的演示。排除两个截点的包名在旧 160 条中出现过的演示，按官方类别优先再按演示编号升序，每个末截点应用最多四段，最多 48 段。另列与 Act2 / AMEX 也不重叠的子集。对重复输入不按答案去重。原始序列只用于抽样及评分，不把截点顺序、目标或后续内容透露给模型。
- 输入仅含当时已到达的手势与脱敏控件角色、资源键和几何。系统键固定为返回、桌面。点击坐标只关联旧页面的可点击节点，无法唯一定位时保留在全量点击分母。坐标推断的旧控件仍是 hit_test。无来源保证的节点序号、相同名字和类名不能当成对象 ID。真实触摸时间不可得，合成时钟只为构造合法帧。
- 每段终点说明在预测前映射到最多两个可接受动词。未覆盖、冲突或不明确的目标留空，保留其动作分数。标注只代表任务终点。按末截点评分为主，首截点为观察随时间变化的结果。按末截点包名成组重采样 5,000 次。真实公开演示、带验证记录的设备脚本、合成轨迹和故障注入分开。

### 事先约定的小样本补充

在第一批仍在提取、尚未打开任何目标或预测时，已观察到前 400 条里只有 22 条归入这两个子集。若首批筛选后不足 24 段，再对第 2 分片执行完全相同的提取和抽样，上限同前。排除与首批入选包重复的末截点应用，两批合计不超过 48 段。单列原批和附加批，不改原批分母。

## 等输入对照与指标

1. 固定 DeepSeek 同一模型，温度 0，最多 850 输出 token，单次 15 秒，模拟 1,500 ms 内命中。单进程串行，按样本循环轮换版本。使用同一组可见事件、控件和零个人记忆。先计算覆盖、错误、拒答、实际模型耗时，再用 `readAgent2` 按最新帧及时限验收。无真实操作间隔时只报模拟及时命中。真实应用访问间隔另算，离线重放无法测线上用户收益。
2. D 只读原始观测和绑定事实直接选操作，S 在相同观测上增加任务进展和当前任务判断，I 进一步在选操作前显式列出目标假设。三组仅改评测端的可见派生状态及回答要求，复用原生序列化和校验。另跑原生 V10 与 V9。若修复前后送往服务的内容逐字一致，使用同一份真实响应配对复放，另计输入相同数和输出差异，不把共享响应计作两次独立采样。D/S/I 的差异包含表达方式和输出长度的影响。
3. 固定简单基线为猜旧集最常被接受的 search、始终点击、重复最近一次可评手势、取首个可点击控件和可点击控件均匀随机期望。search 在旧集为事后诊断。补报去除所有允许 search 的样本后的结果。任何一个可接受动词均得分。按每个动词计算时，样本权重为可接受标签数的倒数，命中任一可接受标签就给这条样本记对，再对有支持的动词等权取平均。另报按完全相同的可接受标签集合分组的宏平均。拒答和失败按未命中，另列作答精度。终点可判定与否不影响行为计分。
4. 核对每组的对象引用、已核验旧树命中、来源挂起、真实多目标输出。另注入首两个可用控件，检查经 Agent2 投影后能否区分。只检验信息保留，无法推断实际资源收益。既有任务转移错误按模型漏提、无效绑定、同任务、恢复来源、共享步骤、投影等环节诊断。禁止凭样例修改业务规则或降低安全门槛。

## 复测与文件说明

主协议在 `5d0a249` 固定，补样条件在 `16801b0` 固定。公开前缀与终点标注在 `7c03b4e` 封存，随后才调用模型。修复后模型实测使用 `b34d84e`，后续 `122fa25` 仅补上结束后原样刷新仍应保持关闭的情形。已逐条核对 30 个新公开截点、13 个合成截点、19 条脚本和 80 条旧公开输入，两个提交的模型输入、候选、任务状态、来源和活跃证据相同。现在这些样本已转为回归用途。

- [逐条结果](audit-cases.csv) 的 `group` 为末截点应用分组，`novel` 表示同时排除了 Act2 / AMEX 包名。每个预测格按手势、控件键和唯一主意图顺序记录，短横线表示空值。D、S 未要求输出意图。无目标标注时仅计行为。实际点击缺控件键仍算入全部点击。R 为修复版，pre 为修复前。
- [分动词指标](audit-classes.csv) 的 `eligible` 是允许该动词的样本数，`accepted_hits` 包含同样可接受的其他动词。`weighted_hits / weight` 用于宏平均，仅统计正权重类别。`emitted` 和 `exact_hits` 按实际输出动词计数。该类空答为 `eligible` 减 `eligible_answered` 再减 `eligible_errors`。完全相同的 pre 和 R 仅列 R。旧集 release 的运行时代码与 `6b08622` 相同。
- 使用 [官方节点定义](https://github.com/google-deepmind/android_env/blob/main/android_env/proto/a11y/android_accessibility_node_info.proto) 读取可见、启用、非密码节点。点击只匹配包含坐标的最小可点击节点，最小面积并列时不定标签。模型看不到 episode 编号、分组、原始目标或未来动作。

在仓库根目录使用 Node 24 和 PowerShell 7。日常回归只需 `node --test`。完整复算另需本地忽略的历史数据和模型响应。旧数据包括 [先前协议](protocol.md) 中的 Act2、AMEX、LSApp、AndroidControl 第 0 分片、分支归档和旧评测日志。补充的设备、请求审计包仅在本地回放。

```powershell
node --test
node evaluation/audit-score.mjs
node evaluation/audit-score.mjs --csv
node evaluation/audit-score.mjs --cases
node evaluation/audit-check.mjs
node evaluation/audit-check.mjs --device
node evaluation/switches.mjs
node evaluation/requests.mjs
node evaluation/score.mjs --release --csv
```

从源数据重建时先按旧协议准备历史输入。以下命令额外流式读取两个公开分片，最多 3.5 GiB。模型实测使用本地凭据，会产生用量，已有完整日志时跳过重复调用。独立重跑用空的评测缓存副本并保留原记录。温度 0 不保证跨批次输出和延迟完全一致。

```powershell
$dir = 'evaluation/cache/trajectory-fix'
$null = New-Item -ItemType Directory -Force -Path $dir
git archive --format=zip -o "$dir/6b08622.zip" 6b08622 demo
Expand-Archive -LiteralPath "$dir/6b08622.zip" -DestinationPath "$dir/6b08622" -Force
Invoke-WebRequest 'https://storage.googleapis.com/gresearch/android_control/test_subsplits.json' -OutFile "$dir/test_subsplits.json"
node evaluation/android.mjs --holdout
node evaluation/android.mjs --supplement
foreach ($set in 'fixtures','traces','public') {
  node --env-file=.env evaluation/audit-run.mjs $set --live
}
```
