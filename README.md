# Agent 1 单次大模型预测

本分支从 `1970d10` 创建。`predict()` 和 `POST /api/predict` 默认把同一会话的结构化观测一次交给模型，由模型返回 JSON，预测当前任务、意图、下一步操作、任务转移和下一款前台应用。运行时仅需 `demo/` 和 Node.js 24，无第三方依赖。引擎版本为 9，快照和 Agent 2 信封版本均为 1。

查看[配对实测和复现步骤](evaluation/README.md)，或对照[原格式输入](tests/fixtures/forecast.json)与[完整 HTTP 输出](evaluation/example.json)。

## 使用原有请求

在仓库根目录运行以下命令。直接版默认每次完整预测调用一次 DeepSeek。将 `.env` 换成本机已有的配置文件路径即可，无需复制密钥。

```powershell
node --env-file=.env demo/server.mjs
```

在另一个终端用原接口查看预测。

```powershell
$base = 'http://127.0.0.1:8766'
$result = Invoke-RestMethod -Method Post -Uri "$base/api/predict?include=agent2" -Headers @{Origin=$base} -ContentType 'application/json' -InFile 'tests/fixtures/forecast.json'
$result.error
$result.agent2.semantic | ConvertTo-Json -Depth 12
```

对照原版时在启动命令末尾加 `--original`，或在 Node.js 中从 [engine.mjs](demo/engine.mjs) 导入参数完全相同的 `predictOriginal`。HTTP 请求体无需增加模式字段。

## 直接调用

在仓库根目录用 `node --test` 运行离线回归。以下示例只做本地计算，可保存为根目录下的 `.mjs` 文件运行。

```js
import { forecast } from './demo/engine.mjs';
import { readAgent2, toAgent2 } from './demo/agent2.mjs';
import input from './tests/fixtures/forecast.json' with { type: 'json' };

const deadlineMs = performance.now() + 3000;
const packet = forecast(input.frames, input);
const latest = input.frames.at(-1);
const semantic = readAgent2(toAgent2(packet), latest, {
  enabled: true, nowMs: performance.now(), deadlineMs
});
console.log(semantic?.app_forecast);
```

- [引擎](demo/engine.mjs) 的 `forecast(frames, options)` 只在本地预判。完整推理用 `await predict(frames, memory, undefined, options)`。先检查 `error`，模型不可用或超时时，`output` 仍包含本地预判。
- `frames` 为同一会话的 1 至 32 帧。`asOf` 限制观测截点，`foregroundHistory` 提供前台历史，`installedApps` 提供应用目录。经核验的实际操作和应用切换可分别用 `learnVerifiedMemory`、`learnForegroundTransition` 生成记录，由调用方保存。
- [Agent 2 接口](demo/agent2.mjs) 在消费时用最新帧和单调时钟校验快照。校验失败返回 `null`。对于异步预测，收到结果时应重新读取最新帧。
- 完整推理可能将筛选后的页面文字、轨迹、记忆和应用候选发送至 DeepSeek。使用脱敏输入，按需配置 `DEEPSEEK_API_KEY` 和 `DEEPSEEK_API_MODEL`。本地预判和测试无需密钥。

## 推理边界

- [观测](demo/observation.mjs) 先按时间、版本和账号截取可见前缀。[能力适配](demo/capabilities.mjs) 将操作映射为行为。新控件可通过 `targets[id].behavior` 声明已知行为类别，原有操作码优先。未识别控件仍可作为动作候选。
- [模型请求](demo/model.mjs) 沿用 `trajectory`、`context`、`current_view`、`candidates`、`branches` 和 `memory`。只发送筛选后的字段，候选分支的任务标签和目标留在本地。即使请求明确、搜索入口唯一或页面空白，直接版也调用模型。
- [输出校验](demo/proposal.mjs) 将模型选择的键绑定回本次观测的动作、对象、事件和任务分支。保留合法动作的原始顺序，跳过习惯重排、规则补选和语义融合。多个目标共享首选动作时，关联的后续任务放入 `conditional_tasks`。
- 默认有两款以上可选应用时，模型会收到打乱顺序的 `app_choices`，包括候选应用 ID、名称和已提供的能力。候选可来自安装目录、历史或当前轨迹，不附带统计权重或原始前台日志。模型用同一份 JSON 的 `destination.order` 给出去向。仅有一个候选时直接列出，`semanticFusion: false` 或 `'off'` 可关闭模型的应用排序并保留本地应用预判。其他原有融合策略由 `predictOriginal` 提供。
- 应用排序的 `ranking.source` 可为 `model`、`single` 或 `fallback`。模型顺序对应的权重只表达名次，额外推荐 `outside` 与切换时间估计 `timing` 留空。去向缺失或非法时单独回退应用排序。整份提案无效、超时或取消时返回带 `error` 的本地预判。流式首包和 `forecast()` 仍使用原版的本地预判。

## 组合提案

下面用本地适配器模拟两个候选，运行时无需密钥。

```js
import { predict } from './demo/engine.mjs';
import { toAgent2 } from './demo/agent2.mjs';
import frame from './tests/fixtures/map.json' with { type: 'json' };

const goal = { object_type: 'location', entity: 'e1', support: 'inferred', evidence: [42] };
const proposal = {
  task: 'place_lookup', stage: 'details', task_support: 'supported', evidence: [42],
  actions: ['s1', 'r1'],
  intents: [
    { ...goal, action: 'share', target: 'contact', actions: ['s1'] },
    { ...goal, action: 'navigate', actions: ['r1'] }
  ]
};
const { output } = await predict([frame], [], async () => ({ model: 'offline', proposal }));
const { semantic } = toAgent2(output);
console.log(semantic.intent, semantic.intent_candidates);
```

- `action`、`object_type`、`target` 从[受控词表](demo/vocabulary.mjs)独立选取，可自由组合。未知对象用 `other` 和实际 `entity` 键表达。没有直接对象时允许为空。每条 `evidence` 必须引用当前前缀中的真实事件。候选内的 `actions` 是顶层操作键的子集。
- `supported` 优先于 `inferred`。同级竞争时 `semantic.intent` 为 `null`，保留 `intent_candidates`。每条候选中的 `action_ranks` 指向 Agent 2 去重后的操作，`object_rank` 只在当前快照有效。候选不含对象原文和模型理由。
- 旧适配器仍可提交单个 `intent`，与 `intents` 互斥。旧标签无法覆盖新组合时，兼容字段为 `other`。旧单标签提案保留标准词表与增强词表之分。新协议使用统一词表，`semanticMode: 'enhanced'` 在直接版中追加通过校验的观测。原版还会追加词义说明和推理提示。

## 原版的个人记忆

下面的学习与重排策略适用于 `predictOriginal`。直接版仅把原有输入协议允许的记忆摘要提供给模型，不按已核验的个人偏好调整模型顺序。

- 已核验的控件偏好要求同一账号、应用、版本、页面和操作上下文。跨应用只参考在多个应用、多个独立会话中得到支持的行为类别，在没有具体动作时输出 `behavior_only`。不会跨应用选择控件或确认目标。
- 默认 `semanticFusion: 'adaptive'`。任务和唯一目标均有有效证据时才可使用分级语义历史。推测只读，直接支持还需后续真实切换及核验回执才能学习。并存候选、未知语义、过期证据和回放快照均不能写入分级语义记忆。
- 组合语义、旧分级标签和旧未分级标签分别检索。既有应用访问记录和独立核验的控件证据仍可使用。实际行为由调用方核验，预测结果本身不充当真值。

## 可选的本地 HTTP 服务

用 `node demo/server.mjs` 启动，读取本地配置时可用 `node --env-file=.env demo/server.mjs`。服务只监听 `127.0.0.1`，默认端口 `8766`，可用 `AGENT1_PORT` 修改。

| 接口 | 返回 |
| --- | --- |
| `POST /api/forecast` | 本地快照 |
| `POST /api/predict` | 完整推理结果。加 `?stream=1` 按行返回 JSON，先发 `forecast`，再发 `result` 或 `error` |

两者都接受包含 `frames` 的 JSON 对象，可加 `include=agent2` 查询参数。请求需带同源 `Origin` 和 `Content-Type: application/json`。以下 PowerShell 示例无需密钥。

```powershell
$base = 'http://127.0.0.1:8766'
Invoke-RestMethod -Method Post -Uri "$base/api/forecast?include=agent2" -Headers @{Origin=$base} -ContentType 'application/json' -InFile 'tests/fixtures/forecast.json'
```

完整工具、实验和历史报告保留在 `refactor/agent1-pipeline` 分支。
