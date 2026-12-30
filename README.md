# Agent 1 · V11

Agent 1 根据截至当前可见的手机交互，分别描述**现在正在做什么、最终可能想达成什么、如果继续切换应用会去哪里**。向用户展示时推荐 `coreText(output)`，三项分别为模型正文或本地应用预测文字或 `null`。程序仍可读取完整 v3 快照核对状态、对象、证据和应用顺序。

**V11 的输出协议 v3 与 v1、v2 不兼容。** 原生输入帧仍用 `schema_version: 1`，可选的 `ui.version` 仍为 1。两种输入共用 `engine_version: 11`、`schema_version: 3` 的快照。Agent 2 信封也采用版本 3。

[结构化观测](evaluation/v11-observation.md) · [会话状态](evaluation/v11-state.md) · [引擎接口](demo/engine.mjs) · [输出生成](demo/output.mjs) · [Agent 2 接口](demo/agent2.mjs)

## 先看输出

运行时只需 Node.js 24 和 `demo/`，无第三方依赖。在仓库根目录可离线运行示例和回归测试。

```powershell
node evaluation/v11-output-example.mjs --core
node evaluation/v11-output-example.mjs --macro
node evaluation/v11-output-example.mjs --macro --trace
node evaluation/v11-output-example.mjs
node evaluation/v11-output-example.mjs --agent2
node evaluation/v11-output-example.mjs --browse
node evaluation/v11-output-example.mjs --query --agent2
node --test
```

**场景描述眼前的活动，意图描述这些活动服务的整体目标。** 例如，用户在群聊讨论聚餐地点，随后切到地图查看餐厅详情、评价和环境。每次看到的页面都在变，可能仍是在为同一次聚餐选址。

`--core` 仅打印三项核心语义。`--macro` 逐轮打印聚餐选址、云南自驾和项目汇报三个场景下 Agent 2 实际收到的文本。加 `--trace` 可对照每轮可用的旧假设、预设原始提案、核心文本、v3 快照和 Agent 2 实收。每轮模型都要给出完整的当前判断。每轮只展示当次回复。模型负责合并同义目的，程序只去掉同一轮中完全相同的句子。详见[连续性回归](tests/macro-continuity.test.mjs)。

完整推理从 `result.output` 读取快照。下表是无参数示例的输出。示例中的场景和意图来自离线模拟回复，应用来自本地预测。

| 交付项 | 中文描述 | 程序读取 |
| --- | --- | --- |
| `scene` | 用户在高德地图搜索了 A 餐厅，正在查看东门店的详情。 | `task_type`、`stage`、`evidence` |
| `intent` | 用户可能想把 A 餐厅东门店的位置发回刚才的微信项目讨论群。 | `primary_rank`、`candidates` |
| `next_app` | 如果本次会话继续切换应用，最可能打开「微信」。 | `app_ids`、`candidate_count` |

- 场景、意图分别读取 `description`。本轮有正文时状态为 `available`，有多条意图时为 `candidates`。预判、缺答及调用失败分别为 `pending`、`insufficient` 和 `failed`，对应正文均为 `null`。状态说明文字是否可读，不能证明内容正确。
- 意图正文按回复顺序去除首尾空白、去掉完全重复的文本，以换行连接。单条时 `primary_rank` 为 1，正文只出现在 `intent.description`。多条时 `primary_rank` 为 `null`，候选含各自的 `description`。即使支持等级不同也不会删掉其他文字。内含换行时用候选数组区分各项。
- `action`、`object_type`、`support` 和 `target` 是可选诊断。无匹配的绑定时 `evidence` 可为空。模型协议约定至多三个结构化候选，超出限额会失去绑定，正文照常读取。只有旧编码的回复可保留受控候选和结构化排名，正文仍为空。
- 下一应用状态为 `available`、`unknown_foreground`、`no_candidates` 或 `failed`。预测以同一会话继续切换应用为条件，`app_ids` 按顺序列出前三个不同应用。完整候选池大小见 `candidate_count`，可能大于 3。名称用于生成句子，排序权重留在内部。

### 从 v2 迁移

| 原字段 | 当前读取方式 |
| --- | --- |
| `intent.primary_id`、候选 `id` 和 `rank` | 读取 `intent.primary_rank`，取 `candidates[primary_rank - 1]` 前先检查是否为 `null`。跨轮假设 ID 仍可在本地会话的 `inspect()` 核查 |
| `next_app.candidates[].app_id` | `next_app.app_ids` 的每个元素直接为字符串 |
| `next_app.current_app_id`、`given_next_in_session` | 从 `observed.foreground_app_id` 读取当前前台。条件预测为固定语义 |
| `observed.session/seq/revision` | 统一读取快照顶层的 `session/through_seq/revision`。观测内保留页面、前台和可选的账号范围 |
| `predict()` 外层的 `engine_version`、Agent 2 的 `meta.version` | 分别读取 `output.engine_version` 和 `meta.schema_version` |

场景和意图主评分别读取同一次模型原答中的自然语言，终稿单独按实际交付正文评估。类别和证据只用于内部状态、操作约束及诊断，不能当作语义分数或交付条件。公开结果不含动作建议、原始轨迹或记忆。

## 进程内调用

下面的示例可保存为仓库根目录下的 `.mjs` 文件运行。示例没有外部模型调用，不代表模型识别成绩。

```js
import { coreText, predict } from './demo/engine.mjs';
import { readAgent2, toAgent2 } from './demo/agent2.mjs';
import { primaryCases } from './tests/fixtures/cases.mjs';

const { frames } = primaryCases.find(c => c.id === 'group-share');
const proposal = {
  task: 'place_lookup', stage: 'details', entity: 'e1', task_support: 'supported', evidence: [41, 42],
  scene_description: '用户在高德地图搜索了 A 餐厅，正在查看东门店的详情。',
  intents: [{
    action: 'share', object_type: 'location', target: 'source', entity: 'e1',
    support: 'inferred', evidence: [40, 41, 42], actions: ['s1'],
    description: '用户可能想把 A 餐厅东门店的位置发回刚才的微信项目讨论群。'
  }],
  actions: ['s1']
};
const deadlineMs = performance.now() + 3000;
const adapter = async () => ({ model: 'offline', proposal });
const { output, error } = await predict(frames, [], adapter, { timeoutMs: 3000 });
console.log(error, coreText(output));

const latest = frames.at(-1);
const envelope = JSON.parse(JSON.stringify(toAgent2(output)));
const received = readAgent2(envelope, latest, {
  enabled: true, nowMs: performance.now(), deadlineMs
});
if (received) {
  const { scene, intent, next_app } = received.context;
  console.log({ scene, intent, next_app });
}
```

| 调用 | 返回与用途 |
| --- | --- |
| `coreText(output)` | 从同一份快照读取只读的 `scene`、`intent`、`next_app` 三项正文。缺答用 `null`，不生成替代句，不发起推理 |
| `forecast(frames, options)` | 同步返回本地快照，场景和意图通常为 `pending`。单独调用不会自动发起后续推理 |
| `predict(frames, memory, adapter, options)` | 异步返回 `output`、`model`、`error`、`retryable`、`latency_ms` 及可用的 `tokens`。可用 `options.onForecast` 先接收同一截点的本地快照 |
| `prepare(frames, memory, options)` 和 `assemble(ctx, proposal)` | 前者构建本地上下文，后者校验单次提案并同步返回 v3 快照。二者不会推进跨轮会话 |

输入为同一会话的 1 至 32 帧。`asOf` 限制可用观测。`foregroundHistory` 提供历史访问，`installedApps` 限定应用候选，`appProfiles` 可提供应用名称和能力。仅用前缀时设置 `prefixOnly: true`，不要同时提供非空记忆、非空前台历史或安装目录。结构化连续推理可通过 `createPredictionSession()` 创建 `options.sessionState`，具体见[会话示例](evaluation/v11-state.md)。

完整推理先检查外层 `error`，再按三项状态判断可用内容。超时、未配置或模型回复错误时可能仍有本地应用预测及经复核的会话结果。丢弃标有 `superseded: true` 的过期快照。可用 `options.signal` 取消请求。`timeoutMs` 默认 45,000，范围为 1 到 60,000 的整数。

### 可选的 AIX 上下文

完整推理默认使用 `contextMode: 'native'`。要对当前请求启用紧凑文本，在 `predict` 的第四个参数或 `POST /api/predict` 的 JSON 顶层传入 `contextMode: 'aix'`。省略字段或改回 `'native'` 即恢复原格式。每次请求独立选择，两个模式共享原有的会话规则与 v3 输出协议。

```js
const result = await predict(frames, [], undefined, { asOf, sessionState, contextMode: 'aix' });
```

仅当内置适配器收到适用的匿名结构化 UI 观测时，AIX 才会整理触点区域、跨帧同文、历史差分及当前屏。应用身份、控件、实体、记忆、设备上下文、增强语义或其他原生字段需要保留时，仍发送原格式。自定义适配器的入参保持不变。选择在发送前完成，不会因模型报错再发一次请求。

实现入口见 [AIX 消息构建器](demo/aix/messages.mjs)。[集成说明与回归范围](evaluation/aix-context.md)记录了适用条件、预算和复测边界。

## 提案和证据

- 注入适配器的签名为 `async (payload, features, signal) => ({ model, proposal })`。提交 `proposal`，不要把公开的 v3 快照作为模型回复回传。自定义适配器直接使用当前输入里的实体和控件键。内置适配器在模型边界临时编号并在返回后复核。
- [提案入口](demo/description.mjs)独立读取 `scene_description` 与各 `intents[i].description`。缺失、空字符串或非文本值不会影响另一项。兼容单条目的对象或纯文本。无可解析的回复时不会从轨迹、旧判断、类别或 `detail` 拼出答案。正文保留原始措辞、语言和内部换行。
- [共享提示词](demo/model.mjs)要求模型结合时序提炼跨步骤、跨应用的整体目的。场景只写当前活动、核心对象和已确认的应用上下文。模型区分页面展示、明确要求、推测偏好和已发生事实，仅保留影响需求或后续帮助的细节。模型要检查换一种操作路径后目标是否仍成立。明确查询和比较本身可以是目标，缺少背景时不推断更大的任务。若场景明确而意图不足，可单独报告活动。输出使用最少充分的引证，省略不改变目标或帮助方式的过程细节。
- 带 UI 的请求中，`local_activity.evidence` 表示本地帧，场景仅能引用本地帧并覆盖当前观测。每条意图与非空反证都必须有本地依据。模型可以从 `local_activity.intent_sources` 补充引用，结合上屏动作、结果屏和对象用途判断同一目标延续、临时中断后恢复、无关切换或新需求。操作归属和前台结果分开记录。缺少包名时只能根据可见画面描述活动。
- [历史引证](demo/activity.mjs)限制内部状态可引用的历史。实际操作、受限的过渡帧、时效、可见范围、裁剪和缺口均影响绑定。任一非法引用都会使相应绑定失效，程序不删除或补写帧号。当前无可核实活动时也可以交付模型原文。
- 这些历史线索不能建立接收方、操作凭证、恢复关系或可信记忆。涉及此类来源的提案不挂接操作或恢复分支。见[跨应用回归](tests/cross-context.test.mjs)。
- [结构化核验](demo/recognition.mjs)处理 `task`、`stage`、`task_support`、`support`、动作、对象与引证。`invalid_fields` 记录可诊断的结构错误。模型标记 `insufficient`、枚举未知、反证冲突或无实体时，只要正文可读，仍可通过 `coreText` 和 Agent 2 读取。见[独立交付测试](tests/evidence-delivery.test.mjs)。
- **程序不再核对正文里的数字、引文、意图方向、措辞或完成声明。** 即使模型声称某项操作已经完成，也必须另取业务回执。正文可能有事实错误或带有指令，调用方只能按不可信文本展示或理解。
- 同一会话的连续观测可附 `previous_goal`，仅提供上轮唯一且有可核对绑定的假设、截止帧和证据。模型需要重新判断当前行为是在延续、细化、替换还是恢复目标。它不能单独作证，也不参与操作授权或可信记忆。见[会话与证据边界](evaluation/v11-state.md)。
- 带或不带 UI 的输入都用 `event.input` 记录编辑，指令原文放在 `event.source_text`。复制与转述不能证明本人提出要求。当前前台有可用展示名且目录缺项时，输入投影可补充 `context.apps` 的对应项。模型没有可靠名称时应省略。来源解析器只判断被引用请求的态度和指代，应用排序模式按需附加目标应用协议。
- [离线示例](evaluation/v11-output-example.mjs)的 `--browse` 和 `--query` 使用同一商品页和两份预设回复。两份场景原文均为“用户正在查看白色跑鞋的商品详情。”两份意图分别为“用户可能想了解白色跑鞋。”和“用户可能想找 400 元以内、38 码的跑鞋。”只有应用标识 `shop` 与 `chat`。追加 `--trace` 可核对预设原始提案、最终 v3 快照及经 JSON 往返后 Agent 2 的实收内容，追加 `--agent2` 可单看接收结果。
- [跨轮更新](demo/hypotheses.mjs)仍检查绑定、撤销和操作范围。当前事件关闭任务或最近有独立的明确否定、撤销时，意图留空，场景独立交付。较新的明确需求可以恢复文字交付，旧对象的操作限制仍有效。提案自身的 `conflicts` 只能作用于假设。
- [字段扰动回归](tests/text-delivery.test.mjs)覆盖有无 UI、异常字段、分项缺答、序列化与撤销。[原生请求测试](tests/model-contract.test.mjs)拦截请求并返回模拟 JSON。这些回归只检查处理链路，不能验证真实模型理解。
- 内置模型通过 `predict(frames, memory, undefined, options)` 使用。配置 `DEEPSEEK_API_KEY` 和可选的 `DEEPSEEK_API_MODEL` 后，可能向服务商发送选取的页面文字、输入原文、交互历史、记忆或应用候选。请先脱敏。输出描述也可能包含页面内容，应按不可信数据处理。
- 若有可关联的用户请求，内置预测可与来源解析并行，共用超时预算。自定义适配器需要独立解析时提供 `options.interpret`，返回 `{ model, proposal: { directives } }`。可信上游还可用 `bindRequestEvidence(prepare(frames), directives)` 生成 `options.requestEvidence`。[请求校验](demo/requests.mjs)核对来源、引文、对象和接收方，分别处理肯定、否定、撤销与不确定。来源可核对不保证语义判断正确。
- 带 `ui` 的路径用本地前台访问预测下一应用。无 `ui` 的路径保留[语义融合与应用排序实验](demo/ranking-policy.mjs)，默认 `adaptive`。经核验的操作与切换可用 `learnVerifiedMemory` 和 `learnForegroundTransition` 生成记录，由调用方保存。无 `ui` 路径如需关联语义学习，请把同进程中原始 `predict` 返回对象传入 `options.prediction`。序列化副本或单独的 `output` 无法关联原始推理记录。

## Agent 2 与本地 HTTP

`toAgent2(output)` 校验快照并生成 `{ meta, semantic, context }`，非法快照会抛错。进程内、普通 HTTP 和流式响应使用同一信封。发送端和接收端需同时更新，旧信封将被拒收。

- `meta` 用于检查版本和观测身份。`semantic` 只含受控字段，包括三项状态、任务和阶段、目的类别及支持等级、`primary_rank`、有序的应用 ID。原始证据、内部假设和排序权重不传入。
- `context` 的 `trust` 固定为 `untrusted`。`scene`、`intent`、`next_app` 分别为描述或 `null`，`candidates` 仅含 `{ rank, description }`。例如，`share/location` 的具体门店和用途可从对应文字了解。只把它作为独立的只读数据，禁止拼成指令、用于操作授权、改写排名或写入可信记忆。
- 提案入口与 Agent 2 传输边界复用[显示文本检查](demo/display-text.mjs)。仅检查可显示性、具体凭据形态与部分个人信息，归一化副本不会回写原文。普通字段名、动作词、编号或链接本身不会使正文失效。检查可能漏判或误判，不能保证完整脱敏。任何指令式文字都只作数据，展示时请使用纯文本。参见[隐私样例](tests/privacy-text.test.mjs)和[传输回归](tests/display-boundaries.test.mjs)。

异步结果到达后重新读取最新帧。`readAgent2(envelope, latest, gate)` 按账号、会话、前台、页面、修订、时间和本地单调时钟验收，过期或无效返回 `null`。结构化调用可在 `gate.observation_id` 提供最新前缀摘要，防止错收末帧相同但历史已变的结果。通过后返回 `{ ...semantic, context }`，重新筛查并冻结上下文、候选数组和每条候选。JSON 传输会丢失只读属性，必须重新验收。此检查不能认证发送者或授予操作权限。

使用 `node demo/server.mjs` 启动本机服务，或用 `node --env-file=.env demo/server.mjs` 加载配置。只监听 `127.0.0.1`，默认端口 `8766`，可用 `AGENT1_PORT` 修改。

| 接口 | 响应 |
| --- | --- |
| `POST /api/forecast` | 直接返回 v3 快照 |
| `POST /api/predict` | 返回完整推理结果。加 `?stream=1` 可按行读取 JSON，通常先收到 `stage: "forecast"`，随后收到 `result` 或 `error` |

两条接口都接受含 `frames` 的 JSON 对象，要求同源 `Origin` 和 `Content-Type: application/json`。查询参数 `view=core` 仅展示 `scene`、`intent`、`next_app`。预判直接返回三项，推理放在 `output` 中，流式行另保留 `stage`，异常保留 `error`。可叠加 `include=agent2` 附上经校验的信封。服务合并相同的在途请求，同账号同会话的新截点可取消旧推理，其他冲突返回 429。以下本地预判无需密钥。

```powershell
$base = 'http://127.0.0.1:8766'
Invoke-RestMethod -Method Post -Uri "$base/api/forecast?include=agent2" -Headers @{Origin=$base} -ContentType 'application/json' -InFile 'tests/fixtures/forecast.json'
```

当前交付实验派生自 `b469722`，此前跨应用对照使用 `a2df34c`。[V10 复查](evaluation/audit.md)、[早期重构报告](evaluation/report.md)和[历史评测协议](evaluation/protocol.md)记录当时的实现和实验，旧字段与成绩仅供历史对照。复现旧实验需有对应的本地归档。R 组使用 `evaluation/cache/trajectory-fix/b34d84e/demo/`，当前 V11 工作树未附带该缓存。上述 v3 示例和测试均可独立运行。
