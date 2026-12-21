# Agent 1 · V8

**实验分支 · [大模型最终排序与 V8 配对评测](doc/Agent%201%20大模型最终排序与%20V8%20配对评测.md)**　在工作台「编辑输入 → 任务推理示例 → 下一应用排序」选择「模型决定顺序」，或给 `/api/predict` 传入 `"semanticFusion": "llm_final"`。大模型参考完整候选和历史统计直接决定前三。`ranking.source` 标明模型、统计回退或无须选择。省略该参数继续使用 V8。

[语义识别与第三应用消融评测](doc/Agent%201%20语义识别与第三应用预测消融评测.md)　工作台可选择「增强语义与模型排序」，或向 `/api/predict?include=agent2` 传入 `"semanticFusion":"grounded"`。该模式扩展任务与意图词表，区分已发生的操作和待选分支。新增观测需要由端侧按当前版本提供。

**下一应用只预测同一会话内下一款不同的前台应用。** 桌面保留在原始轨迹里。地图 → 桌面 → 地图 → 聊天只计一次从地图到聊天的切换。真人 394 次配对回放的 Hit@1 从 46.19% 升至 49.24%，语义重排没有额外改变首选。

[配对评测与复现](evaluation/下一应用配对评测.md) · [评测设计](doc/Agent%201%20评测设计.md) · [任务推理示例](doc/agent1-dependency.example.json)

在工作台选择「编辑输入 → 任务推理示例 → 运行预测」，查看同一截点的统计首选、模型提案与联合排序。任务推理用 `semanticFusion: "dependency"` 显式开启，默认保留有足够个人历史证据时的语义重排。`shadow` 只显示任务推理结果，不据此改写首选。

[未见场景评测与真人回放](evaluation/未见场景评测.md) · [两阶段应用预测与实测](evaluation/两阶段应用预测.md) · [V7 技术说明](doc/Agent%201%20V7%20技术说明.md) · [离线图文版与输入输出示例](doc/Agent%201%20V7%20技术说明.html)

Agent 2 可在 `/api/predict` 或 `/api/forecast` 后加 `?include=agent2`，同时获取原结果与[精简包](doc/agent2-semantic.example.json)。用 [readAgent2](demo/agent2.mjs) 校验最新帧和本地时限，仅将返回的语义正文交给模型。[接口与体积对照](doc/Agent%201%20V7%20技术说明.md#agent-2-精简语义接口)

[打开新版工作台](http://127.0.0.1:8766/) · [第二版验证](doc/Agent%201%20第二版验证.md) · [首轮真机实测](device/report.html) · [模拟回放报告](doc/Agent%201%20Demo%20测试报告.md) · [架构方案](doc/Agent%201%20架构方案.md)

鸿蒙测试机通过 USB 和 HDC 采集控件树。程序合并观测修订、提取候选、按需调用 `deepseek-flash`，再结合当前页面和历史证据输出 Agent 2 可读的语义快照。首选任务和条件分支分别存放在 `next_tasks` 与 `conditional_tasks`。尚未接入手机常驻服务或 OS 调优。

## 体验

「时钟归档」与「地图归档」保存了 V7 的真机轨迹。两个例子均从桌面进入应用，V8 没有上一应用可供返回，剩下的候选只有计算器。[V7 控件语义实验](evaluation/下一应用与控件语义.md)和[稀疏历史实验](evaluation/稀疏历史与任务推理实测.md)采用旧口径，数据留作历史记录。

[V6 跨应用预测](evaluation/跨应用预测.md) 对比下一应用、切换时间与任务恢复，附真机异步采集结果。在工作台选择「合成测试」并打开「编辑输入」，粘贴[模拟用户轨迹](doc/agent1-forecast.example.json)即可本地试跑，查看回到群聊的证据与近期三款应用之外的候选。

[下一步预测优化](evaluation/next.html) 分解当前识别提升但下一步首选持平的原因，对比近期习惯和应用转移的作用。[方法与复现](evaluation/下一步预测.md)

[联合推理与历史误差](evaluation/joint.html) 比较真实历史和模型自行识别的历史，拆分当前识别与记忆检索对下一步预测的影响。[实现与复现](evaluation/联合推理.md)

[个人记忆评测](evaluation/report.html) 对照五套公开数据的留出结果和 27 个真机回放截点。[评测方法与复现](evaluation/README.md) 说明数据来源、记忆适用条件和 V5 接口。工作台的「公开评测」可直接查看结果。

[分层预测真机报告](device/hierarchy/report.html) 对照四个应用的 29 次主测与 27 次独立复测。[接入与评测说明](device/hierarchy/README.md) 包含行为级输出、按钮级输出及两个 Agent 2 示例。

[意图预测数据集与开源方案调研](doc/Agent%201%20意图预测数据集与开源方案调研.md) 收录四套公开数据的实测基线、方法选型与下一轮实验方案。

[习惯变化与反馈学习](device/feedback/report.html) 收录 16 次真机对照和 6 次独立补测。新版先检查刚提交的搜索词，再结合跨会话的近期选择。两种偏好接近时保留模型首选，补充同一对象上的筛选备选。[Agent 2 输出示例](device/feedback/agent2-example.json) 展示当前版本对实测轨迹的回放。

[个人记忆真机对照](device/memory/report.html) 收录两种模拟习惯的 6 条学习记录及 8 条独立验证记录。[实验记忆](device/memory/memory.json) 只用于模拟用户，未合入默认工作台的预测。

工作台默认显示已保存的结果，浏览报告不调用模型。选择案例可查看轨迹、预期和实际结果，切到输入或输出标签可复制完整 JSON。点击「编辑输入」修改模拟轨迹，运行后调用当前模型，独立展示新结果，不覆盖原始分数。

- **真机回放** 对照首轮 12 个截点的两版结果。**新增实测** 展示第二轮 6 次操作，详情标题未核实的一次单列。
- **合成测试** 有 14 条轨迹。先对比前两条，它们的当前页面和操作完全相同，个人历史不同。
- **留出验证** 有 5 条另外构造的轨迹。模型提示词与候选规则沿用主测试复测版。
- **初版对照** 保留加入任务候选之前的原始结果，仅供比较。

## 本地运行

使用 Node.js 24，无需安装额外依赖。可双击 `start-demo.cmd` 读取保存的报告，或将自己的 `.env` 文件拖到该启动器上启用模型。配置文件只需包含 `DEEPSEEK_API_KEY`、`DEEPSEEK_API_URL` 与 `DEEPSEEK_API_MODEL`。项目没有复制密钥。

在 PowerShell 中进入项目目录，以下命令的 `.env` 可替换为实际文件路径。

```powershell
Set-Location C:\agent1
node.exe --env-file=".env" demo/server.mjs
```

用浏览器访问 http://127.0.0.1:8766/ 。服务仅监听本机地址。终端中按 Ctrl+C 停止。若旧版 8765 工作台已配置模型并仍在运行，新进程可设置 `$env:AGENT1_REUSE_V1='1'` 后运行 `node.exe demo/server.mjs` 复用其模型。

## 应用访问与预测

- 原始帧保留桌面、交互和时间。[应用访问序列](demo/app-visits.mjs)按会话切分，跳过 `home`、`com.ohos.sceneboard` 和不超过 5 秒的连续系统浮层，合并相邻同应用。锁屏、熄屏、长浮层和会话结束断开路径。桌面上可继续识别场景，应用预测为空。
- `foregroundHistory` 可直接传同一用户已完成会话的原始前台记录。`learnForegroundTransition(frames, next, audit, options)` 的 `next` 可为单帧，或从截点后到首个不同应用的连续帧数组，例如 `[home, A, B]`。核验通过后用返回记录替换 B 的原始观测。旧控件与语义标签不参与新版投票。
- `foreground_forecast` 和 Agent 2 的 `semantic.app_forecast` 均排除当前应用、桌面及系统状态。`rank_weight` 表示继续切换这一条件下的排序权重。`outside` 独立提名近期三款应用之外的候选。切换时间包含经过桌面的等待。`via_home` 描述途径，目标仍是应用。
- `installedApps` 可限制可选应用，`appProfiles` 可为候选提供名称和能力。`prefixOnly: true` 只用当前会话，不能同时提供历史记忆或目录。

## 推理链路

[引擎](demo/engine.mjs) 提供两个入口。两者都通过[观测整理](demo/observation.mjs)合并截点前可见的修订，绑定前台控件、事件和可恢复任务，再计算[前台应用预测](demo/foreground.mjs)。

- `forecast` 只做本地预判，返回任务上下文、应用去向和可判断的行为类别，保留空的具体动作列表。
- `predict` 优先解析明确请求和本地规则，其余交给[模型](demo/model.mjs)。[候选组装](demo/proposal.mjs)把提案绑定到真实控件和证据，[分层排序](demo/hierarchy.mjs)结合个人记忆调整动作，[快照校验](replay/chain.mjs)检查版本和引用后输出给 Agent 2。

[样例评分](demo/score.mjs)用同一套观测逻辑还原候选。`gold` 只参与评分。跨应用评测通过[逐步回放](evaluation/forecast-replay.mjs)先给上一步计分，再把当前事件加入历史。

## 测试与复跑

在项目目录运行离线测试。Node.js 自动发现各目录的测试，Python 检查公开数据的清洗和分段。

```powershell
node.exe --test
python -m unittest evaluation.test_prepare
```

已有评测缓存时，可只读复核选参和报告。任一文件与重算结果不一致时立即停止。

```powershell
foreach ($stage in 'fit','run','joint-fit','joint-run','next-fit','next-run') {
  node.exe "evaluation/$stage.mjs" --check
  if ($LASTEXITCODE) { throw "$stage 复核失败" }
}
```

以下命令会调用模型并按组覆盖报告。批量测试对临时网络故障最多重试一次，等待时长计入耗时。

```powershell
node.exe --env-file=".env" device/replay-v2.mjs
node.exe --env-file=".env" demo/run.mjs
node.exe --env-file=".env" demo/run.mjs --holdout
node.exe --env-file=".env" demo/run.mjs --no-memory
```

在采集机上可从 HDC 回执复核点击时序、重建记忆并重新生成反馈报告。以下命令只读已有轨迹，不操作手机或调用模型。

```powershell
node.exe device/feedback/audit.mjs
node.exe device/feedback/check-patch.mjs
node.exe device/feedback/render.mjs
```

[主测试 1](demo/cases.mjs) · [主测试 2](demo/cases-extra.mjs) · [留出集](demo/holdout.mjs)

新增任务类别时同步维护[任务词表](demo/vocabulary.mjs)、模型提示词、页面可选路径和样例标注。工作台会向 DeepSeek 提交筛选后的语义数据，仅使用脱敏模拟内容。
