# Agent 1 · V8

Agent 1 根据当前可见的交互帧、控件和已核验的历史，预测当前任务、意图、下一操作及同一会话内的下一款不同前台应用。默认保留 V8 的统计先验和自适应融合。语义识别强度与应用排序方式可分别选择。

[重构与回归报告](doc/Agent%201%20重构与回归.md) · [输入示例](doc/agent1-dependency.example.json) · [Agent 2 精简包](doc/agent2-semantic.example.json) · [实验归档](evaluation/archive/README.md)

## 本地试用

使用 Node.js 24，无需安装运行依赖。在项目根目录启动服务，访问[本地工作台](http://127.0.0.1:8766/)，按 Ctrl+C 停止。

```powershell
node.exe demo/server.mjs
```

1. 选择「编辑输入 → 任务推理示例」。示例会自动做一次本地预判。也可粘贴[模拟轨迹](doc/agent1-forecast.example.json)后点击「本地预判」。
2. 选择「语义识别 → 增强」和「下一应用排序 → 仅统计排序」，点击「运行预测」。工作台先显示本地结果，随后显示语义结果。模型不可用时会保留本地预判并显示原因。
3. 浏览报告和本地预判都不会调用模型。工作台显示的旧版报告保留采集时的得分，编辑输入不会覆盖存档。当前没有 V8 主测或留出文件时，工作台读取 V7 档案。

如需实际调用模型，可配置本机 `.env`，用 `node.exe --env-file=".env" demo/server.mjs` 启动。也可双击 `start-demo.cmd` 自动读取项目根目录的 `.env`，或将其他配置文件拖到启动器上。配置项为 `DEEPSEEK_API_KEY`、`DEEPSEEK_API_URL`、`DEEPSEEK_API_MODEL`。默认端口为 8766，可设置 `AGENT1_PORT`。仅在兼容旧版工作台时使用 `AGENT1_REUSE_V1=1`，它指向本机 8765 的 V1 服务。

**数据边界**　完整推理可能将筛选后的语义轨迹、可见文字、匹配的记忆、候选应用和统计信息发送给 DeepSeek。请使用脱敏模拟数据。关闭个性化会禁用个人历史，当前页面内容仍可参与推理。只需本地计算时用 `forecast` 或 `/api/forecast`。不要提交密钥、设备日志和私有缓存。

## 预测接口

服务仅监听 `127.0.0.1`。POST 使用同源 `Origin` 和 `Content-Type: application/json`，请求体是含 `frames` 的对象。工作台也接受纯数组，发送时自动包装。可用 `?include=agent2` 在响应中附带精简包。

| 接口 | 返回 |
| --- | --- |
| `POST /api/forecast` | 本地快照，提供可判断的行为类别、任务上下文和应用预测。具体动作列表为空。 |
| `POST /api/predict` | 单个 JSON 对象，含 `output`、`model`、`error`、耗时及适用的排序诊断。 |
| `POST /api/predict?stream=1&include=agent2` | 逐行 JSON。先收到 `stage=forecast`，正常结束时收到同一截点的 `stage=result`。流开始后的异常用 `stage=error` 结束。关闭编辑器会取消请求。 |

| 请求选项 | 行为 |
| --- | --- |
| `semanticMode` | 默认 `standard`。选择 `enhanced` 后启用增强观测、词表和证据等级。提供的 `observation` 必须绑定当前账号、会话、页面和截点。 |
| `semanticFusion` | 默认 `adaptive`。选择 `false` 或 `"off"` 时应用顺序沿用本地统计，完整推理仍可调用模型识别任务。可选 `dependency`、`shadow`、`llm_final`。 |
| 兼容预设 | 原有 `"semanticFusion":"grounded"` 等价于同时启用 `"semanticMode":"enhanced"` 和 `"semanticFusion":"llm_final"`。 |
| `timeoutMs` | 完整推理预算，默认 45,000 毫秒。可选 1 到 60,000 之间的整数。 |
| `asOf` | 限制可见观测。实际截点是触发帧自己的 `available_at`，迟到修订不会回填到过去。 |

`frames` 需为 1 到 32 帧。轨迹与配置限 64,000 字节，`foregroundHistory` 和 `memory` 数组按紧凑 JSON 计算，共享额外 4 MiB。前台历史最多 4,096 条，记忆数组最多 512 条，其中通过范围筛选的页面及任务记忆最多 24 条。建议提交紧凑 JSON。

**先检查 `error` 再消费完整结果。** 未配置、连接失败、超时、整体响应无效或调用取消时，`output` 仍可提供本地快照，`error` 分别为 `unconfigured`、`unavailable`、`timeout`、`malformed`、`cancelled`。调用方可检查 `retryable`。应用排序和任务字段分别校验，局部失败还需检查 `ranking.source`、`ranking.semantic_invalid` 或 `dependency.reason`。输入格式、超限、并发占用分别返回 HTTP 400、413、429。单个服务实例同一时刻接受一次完整推理，本地预判仍可用。

Node.js 调用可以在同一次请求内分两步处理。异步结果抵达时，用调用方当前的最新观测和单调时钟分别验收两次结果。

```js
import { predict } from './demo/engine.mjs';
import { readAgent2, toAgent2 } from './demo/agent2.mjs';

export async function predictForAgent2(input, latest, accept, signal) {
  const deadlineMs = performance.now() + 3000;
  const deliver = (stage, packet) => {
    const gate = { enabled: true, nowMs: performance.now(), deadlineMs };
    const semantic = readAgent2(toAgent2(packet), latest(), gate);
    if (semantic) accept(stage, semantic);
  };
  const run = await predict(input.frames, input.memory ?? [], undefined, {
    foregroundHistory: input.foregroundHistory,
    installedApps: input.installedApps,
    semanticMode: 'enhanced',
    semanticFusion: false,
    timeoutMs: 3000,
    signal,
    onForecast: packet => deliver('forecast', packet)
  });
  if (!run.error) deliver('result', run.output);
  return run;
}
```

## 应用访问与预测

- 原始帧保留桌面、交互和时间。[应用访问序列](demo/app-visits.mjs)按会话切分，跳过 `home`、`com.ohos.sceneboard` 和不超过 5 秒的连续系统浮层，合并相邻同应用。锁屏、熄屏、长浮层和会话结束断开路径。桌面上可继续识别场景，应用预测为空。
- `foregroundHistory` 可直接传同一用户已完成会话的原始前台记录。`learnForegroundTransition(frames, next, audit, options)` 的 `next` 可为单帧，或从截点后到首个不同应用的连续帧数组，例如 `[home, A, B]`。核验通过后用返回记录替换 B 的原始观测。旧控件与语义标签不参与新版投票。
- `foreground_forecast` 和 Agent 2 的 `semantic.app_forecast` 均排除当前应用、桌面及系统状态。`rank_weight` 表示继续切换这一条件下的排序权重。`outside` 独立提名近期三款应用之外的候选。切换时间包含经过桌面的等待。`via_home` 描述途径，目标仍是应用。
- `installedApps` 可限制可选应用，`appProfiles` 可为候选提供名称和能力。`prefixOnly: true` 只用当前会话，不能同时提供记忆、前台历史或 `installedApps`。

## 代码入口

| 职责 | 入口 |
| --- | --- |
| 版本截断、账号范围、模型可见字段 | [observation](demo/observation.mjs) · [model-input](demo/model-input.mjs) · [identity](demo/identity.mjs) |
| 统一编排、本地先行、取消和降级 | [engine](demo/engine.mjs) · [inference](demo/inference.mjs) · [server](demo/server.mjs) |
| 语义与排序模式、应用候选及诊断 | [options](demo/shared/options.mjs) · [ranking-policy](demo/ranking-policy.mjs) · [foreground](demo/foreground.mjs) |
| 提案与证据、场景规则、通用排序 | [proposal](demo/proposal.mjs) · [scenes](demo/scenes/policy.mjs) · [refine](demo/refine.mjs) · [hierarchy](demo/hierarchy.mjs) |
| 快照校验与下游投影 | [snapshot](demo/snapshot.mjs) · [agent2](demo/agent2.mjs) |
| 评分与回放 | [score](demo/score.mjs) · [forecast-replay](evaluation/forecast-replay.mjs) · [http-replay](evaluation/http-replay.mjs) |

新增业务场景时先在 `demo/scenes/` 实现控件和目标绑定，保持通用排序与页面文案独立。新增任务类别时同步维护[词表](demo/vocabulary.mjs)、提示词、Agent 2 映射和样例。标注 `gold` 仅用于评分。

## 回归测试

在项目根目录执行。以下基础测试无需模型、设备和本地缓存。Windows 如未配置 `python` 命令，可使用实际 Python 解释器路径。

```powershell
node.exe --test
python -B -m unittest evaluation.test_prepare
```

[重构与回归报告](doc/Agent%201%20重构与回归.md)包含缓存复核、设备存档核验及与原提交逐条对照的命令。

<details>
<summary>历史评测和样例</summary>

**下一应用只预测同一会话内下一款不同的前台应用。** 桌面保留在原始轨迹里。地图 → 桌面 → 地图 → 聊天只计一次从地图到聊天的切换。真人 394 次配对回放的 Hit@1 从 46.19% 升至 49.24%，语义重排没有额外改变首选。

[配对评测与复现](evaluation/下一应用配对评测.md) · [评测设计](doc/Agent%201%20评测设计.md) · [任务推理示例](doc/agent1-dependency.example.json)

[大模型最终排序](doc/Agent%201%20大模型最终排序与%20V8%20配对评测.md) · [语义识别与第三应用消融](doc/Agent%201%20语义识别与第三应用预测消融评测.md)

[未见场景评测与真人回放](evaluation/未见场景评测.md) · [两阶段应用预测与实测](evaluation/两阶段应用预测.md) · [V7 技术说明](doc/Agent%201%20V7%20技术说明.md) · [离线图文版与输入输出示例](doc/Agent%201%20V7%20技术说明.html)

[打开新版工作台](http://127.0.0.1:8766/) · [第二版验证](doc/Agent%201%20第二版验证.md) · [首轮真机实测](device/report.html) · [模拟回放报告](doc/Agent%201%20Demo%20测试报告.md) · [架构方案](doc/Agent%201%20架构方案.md)

鸿蒙测试机通过 USB 和 HDC 采集控件树。程序合并观测修订、提取候选、按需调用 `deepseek-flash`，再结合当前页面和历史证据输出 Agent 2 可读的语义快照。首选任务和条件分支分别存放在 `next_tasks` 与 `conditional_tasks`。尚未接入手机常驻服务或 OS 调优。

「时钟归档」与「地图归档」保存了 V7 的真机轨迹。两个例子均从桌面进入应用，V8 没有上一应用可供返回，剩下的候选只有计算器。[V7 控件语义实验](evaluation/下一应用与控件语义.md)和[稀疏历史实验](evaluation/稀疏历史与任务推理实测.md)采用旧口径，数据留作历史记录。

[V6 跨应用预测](evaluation/跨应用预测.md) 对比下一应用、切换时间与任务恢复，附真机异步采集结果。在工作台选择「合成测试」并打开「编辑输入」，粘贴[模拟用户轨迹](doc/agent1-forecast.example.json)即可本地试跑，查看回到群聊的证据与近期三款应用之外的候选。

[下一步预测优化](evaluation/next.html) 分解当前识别提升但下一步首选持平的原因，对比近期习惯和应用转移的作用。[方法与复现](evaluation/下一步预测.md)

[联合推理与历史误差](evaluation/joint.html) 比较真实历史和模型自行识别的历史，拆分当前识别与记忆检索对下一步预测的影响。[实现与复现](evaluation/联合推理.md)

[个人记忆评测](evaluation/report.html) 对照五套公开数据的留出结果和 27 个真机回放截点。[评测方法与复现](evaluation/README.md) 说明数据来源、记忆适用条件和 V5 接口。工作台的「公开评测」可直接查看结果。

[分层预测真机报告](device/hierarchy/report.html) 对照四个应用的 29 次主测与 27 次独立复测。[接入与评测说明](device/hierarchy/README.md) 包含行为级输出、按钮级输出及两个 Agent 2 示例。

[意图预测数据集与开源方案调研](doc/Agent%201%20意图预测数据集与开源方案调研.md) 收录四套公开数据的实测基线、方法选型与下一轮实验方案。

[习惯变化与反馈学习](device/feedback/report.html) 收录 16 次真机对照和 6 次独立补测。新版先检查刚提交的搜索词，再结合跨会话的近期选择。两种偏好接近时保留模型首选，补充同一对象上的筛选备选。[Agent 2 输出示例](device/feedback/agent2-example.json) 展示当前版本对实测轨迹的回放。

[个人记忆真机对照](device/memory/report.html) 收录两种模拟习惯的 6 条学习记录及 8 条独立验证记录。[实验记忆](device/memory/memory.json) 只用于模拟用户，未合入默认工作台的预测。

- **真机回放** 对照首轮 12 个截点的两版结果。**新增实测** 展示第二轮 6 次操作，详情标题未核实的一次单列。
- **合成测试** 有 14 条轨迹。先对比前两条，它们的当前页面和操作完全相同，个人历史不同。
- **留出验证** 有 5 条另外构造的轨迹。模型提示词与候选规则沿用主测试复测版。
- **初版对照** 保留加入任务候选之前的原始结果，仅供比较。

[主测试 1](demo/cases.mjs) · [主测试 2](demo/cases-extra.mjs) · [留出集](demo/holdout.mjs)

</details>

<details>
<summary>重新生成报告，需要本机模型配置或采集记录</summary>

以下命令会调用模型并按组覆盖报告。批量测试对临时网络故障最多重试一次，等待时长计入耗时。

```powershell
node.exe --env-file=".env" device/replay-v2.mjs
node.exe --env-file=".env" demo/run.mjs
node.exe --env-file=".env" demo/run.mjs --holdout
node.exe --env-file=".env" demo/run.mjs --no-memory
```

在采集机上也可从已保存的 HDC 回执重新核验时序、重建记忆并覆盖反馈报告。

```powershell
node.exe device/feedback/audit.mjs
node.exe device/feedback/check-patch.mjs
node.exe device/feedback/render.mjs
```

</details>
