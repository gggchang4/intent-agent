# Agent 1 · V11

Agent 1 根据截至当前可见的手机交互，分别描述**现在正在做什么、最终可能想达成什么、如果继续切换应用会去哪里**。向用户展示时推荐 `coreText(output)`，三项分别为简短中文或 `null`。程序仍可读取完整 v3 快照核对状态、对象、证据和应用顺序。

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

`--core` 仅打印三项核心语义。`--macro` 逐轮打印聚餐选址、云南自驾和项目汇报三个场景下 Agent 2 实际收到的文本。加 `--trace` 可对照每轮可用的旧假设、预设原始提案、核心文本、v3 快照和 Agent 2 实收。每轮模型都要给出完整的当前判断。新依据支持的候选取代旧候选，换种说法不会多算一个目标。若同一轮确有不同结果，保留多项，证据同级时不强选主答。详见[连续性回归](tests/macro-continuity.test.mjs)。

完整推理从 `result.output` 读取快照。下表是无参数示例的输出。示例中的场景和意图来自离线模拟回复，应用来自本地预测。

| 交付项 | 中文描述 | 程序读取 |
| --- | --- | --- |
| `scene` | 用户在高德地图搜索了 A 餐厅，正在查看东门店的详情。 | `task_type`、`stage`、`evidence` |
| `intent` | 用户可能想把 A 餐厅东门店的位置发回刚才的微信项目讨论群。 | `primary_rank`、`candidates` |
| `next_app` | 如果本次会话继续切换应用，最可能打开「微信」。 | `app_ids`、`candidate_count` |

- 三项分别读取 `status` 和 `description`。场景和意图都可能为 `pending`、`available`、`insufficient` 或 `failed`。仅知道任务或阶段时，场景为 `partial`。有候选但没有唯一主答时，意图为 `candidates`，`primary_rank` 为 `null`。
- 意图最多三条，数组顺序表示名次。`primary_rank` 从 1 开始，指向证据等级唯一最高的候选，也可能是第 2 或第 3 项。`supported` 强于 `inferred`，两者都不能证明用户已完成目标。
- 每条候选含 `action`、`object_type`、`support` 和 `evidence`。明确接收方时附 `target`，沿用上轮证据时附 `origin: "retained"`。**主答文字只在 `intent.description` 出现一次**，其余候选有各自的 `description`。并列时意图正文按顺序列出同级候选原句，保留各自的不确定措辞。
- 下一应用状态为 `available`、`unknown_foreground`、`no_candidates` 或 `failed`。预测以同一会话继续切换应用为条件，`app_ids` 按顺序列出前三个不同应用。完整候选池大小见 `candidate_count`，可能大于 3。名称用于生成句子，排序权重留在内部。

### 从 v2 迁移

| 原字段 | 当前读取方式 |
| --- | --- |
| `intent.primary_id`、候选 `id` 和 `rank` | 读取 `intent.primary_rank`，取 `candidates[primary_rank - 1]` 前先检查是否为 `null`。跨轮假设 ID 仍可在本地会话的 `inspect()` 核查 |
| `next_app.candidates[].app_id` | `next_app.app_ids` 的每个元素直接为字符串 |
| `next_app.current_app_id`、`given_next_in_session` | 从 `observed.foreground_app_id` 读取当前前台。条件预测为固定语义 |
| `observed.session/seq/revision` | 统一读取快照顶层的 `session/through_seq/revision`。观测内保留页面、前台和可选的账号范围 |
| `predict()` 外层的 `engine_version`、Agent 2 的 `meta.version` | 分别读取 `output.engine_version` 和 `meta.schema_version` |

旧的动作建议、诊断、原始轨迹和记忆均不随公开快照交付。场景和意图的主评只读模型提案中的自然语言，终稿只按实际交付的核心文字单独评估。类别和证据字段用于程序核验。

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

## 提案和证据

- 注入适配器的签名为 `async (payload, features, signal) => ({ model, proposal })`。提交 `proposal`，不要把公开的 v3 快照作为模型回复回传。自定义适配器直接使用当前输入里的实体和控件键。内置适配器在模型边界临时编号并在返回后复核。
- `scene_description` 概括当前活动、核心对象及必要上下文。各 `intents[i].description` 独立说明可能的最终目的，分别用 `evidence` 引用实际事件号。动词、对象类别和接收方从[受控词表](demo/vocabulary.mjs)选择。已知语义超出词表可用 `other` 并保留描述，缺少依据时留空。旧提案只有编码时保留有依据的程序字段，在 v3 描述中标记文字缺失，核心视图和 Agent 2 以 `null` 表示缺答。场景只有两个 `other` 且没有描述时为 `insufficient`。无具体描述的 `other` 动作不产生候选。
- [共享提示词](demo/model.mjs)要求模型结合时序提炼跨步骤、跨应用的整体目的。场景只写当前活动、核心对象和已确认的应用上下文。模型区分页面展示、明确要求、推测偏好和已发生事实，仅保留影响需求或后续帮助的细节。模型要检查换一种操作路径后目标是否仍成立。明确查询和比较本身可以是目标，缺少背景时不推断更大的任务。若场景明确而意图不足，可单独报告活动。输出使用最少充分的引证，省略不改变目标或帮助方式的过程细节。
- 带 UI 的请求中，`local_activity.evidence` 表示本地帧，场景仅能引用本地帧并覆盖当前观测。每条意图与非空反证都必须有本地依据。模型可以从 `local_activity.intent_sources` 补充引用，结合上屏动作、结果屏和对象用途判断同一目标延续、临时中断后恢复、无关切换或新需求。操作归属和前台结果分开记录。缺少包名时只能根据可见画面描述活动。
- [历史引证](demo/activity.mjs)复用连续观测、存活状态和可见性核验。已有强关联来源外，仅补充前两个活动区间中有可见交互或其直接上屏的候选。可比较的非序号时钟限最近五分钟，序号时钟仅确认顺序。最多跨过两个已观测但无可读内容的过渡页，限有手势或紧邻交互的短等待。空页本身不能引证，末屏无活动时仍会拒答。缺帧、错位或窗口缺失、结束和账号边界阻断关联。裁剪后，历史页只有仍可见的输入或来源原文可以留作引证。任一非法引用都会拒绝对应判断，不删除帧号后沿用原句。
- 上述补充来源只能解释意图。它不能建立接收方、操作凭证、恢复关系、购买依据或可信记忆。需要这种来源的提案不挂接操作或恢复分支。重用时复核可见性，Agent2 对自然语言继续按不可信只读内容处理。程序核对证据范围、显式引文、数值和结构化绑定。是否真正相关、任意自然语言中的对象是否等价仍由模型判断。见[跨应用回归](tests/cross-context.test.mjs)。
- `task_support` 单独评价当前活动。明确活动不受意图是否已知、参数是否完整或使用 `other` 的影响。可据观测推断时使用 `inferred`，有明确请求或核实的匹配行为时可用 `supported`。显式 `insufficient` 会保留拒答，非法等级不产生有效场景。省略该字段的旧提案仍按 `inferred` 兼容。意图各自用 `support` 表明依据。参见[独立交付测试](tests/evidence-delivery.test.mjs)。
- 只投递独立成立的核心句。旧 `scene_detail` 与 `intents[i].detail` 不再拼接或单独评分。模型遗漏的条件不会由程序补写。核心本身含无依据的事实时，仍拒绝该句。参见[兼容和安全回归](tests/core-details.test.mjs)。
- 同一会话的连续观测可附 `previous_goal`，仅提供经过校验的上轮单个假设、截止帧和证据。模型需要重新判断当前行为是在延续、细化、替换还是恢复目标。它不能单独作证，也不参与操作授权或可信记忆。见[会话与证据边界](evaluation/v11-state.md)。
- 带或不带 UI 的输入都用 `event.input` 记录编辑，指令原文放在 `event.source_text`。复制与转述不能证明本人提出要求。当前前台有可用展示名且目录缺项时，输入投影可补充 `context.apps` 的对应项。模型没有可靠名称时应省略。来源解析器只判断被引用请求的态度和指代，应用排序模式按需附加目标应用协议。
- [离线示例](evaluation/v11-output-example.mjs)的 `--browse` 和 `--query` 使用同一商品页和两份预设回复。两份场景原文均为“用户正在查看白色跑鞋的商品详情。”两份意图分别为“用户可能想了解白色跑鞋。”和“用户可能想找 400 元以内、38 码的跑鞋。”只有应用标识 `shop` 与 `chat`。追加 `--trace` 可核对预设原始提案、最终 v3 快照及经 JSON 往返后 Agent 2 的实收内容，追加 `--agent2` 可单看接收结果。
- [描述核验](demo/description.mjs)检查文本格式、安全性、引用、明确的对象绑定、引号内的原文及数字。场景数字可来自被引用的页面。意图中的数字须在引用的最近有效编辑或对应指令里出现。程序不自动补引帧、不替模型补写漏掉的预算、不改动作或截短已通过的句子。没有业务回执时，明确声称已付款等描述会被拒绝。某项描述失败时，`invalid_fields` 可含 `scene.description` 或 `intent.description`。其他有效候选和本地应用排序独立保留。
- [同轮去重](demo/intents.mjs)在对象类别、绑定、接收方和来源相同的范围内去除完全相同的描述。不同目标可以共享动作与对象类别。[跨轮更新](demo/hypotheses.mjs)基于本轮完整判断，不要求上一轮与本轮措辞相同。新观测明确给出空集时停止沿用。只有等价刷新、推理失败等情形才可能保留仍有效的旧判断，随候选标注 `origin: "retained"`。类别归一仅用于已有评分接口。
- [原生请求测试](tests/model-contract.test.mjs)拦截实际请求并返回模拟 JSON。[场景与条件回归](tests/scene-details.test.mjs)和[意图回归](tests/purpose.test.mjs)验证校验、时效和传输。它们无法验证实际模型是否理解目的。字面核验无法全面判断未加引号的虚构对象、金额与单位的关系、比较方向或措辞与标签的一致性。只有页面依据的型号等数字也可能被严格的意图检查拒绝。
- 内置模型通过 `predict(frames, memory, undefined, options)` 使用。配置 `DEEPSEEK_API_KEY` 和可选的 `DEEPSEEK_API_MODEL` 后，可能向服务商发送选取的页面文字、输入原文、交互历史、记忆或应用候选。请先脱敏。输出描述也可能包含页面内容，应按不可信数据处理。
- 若有可关联的用户请求，内置预测可与来源解析并行，共用超时预算。自定义适配器需要独立解析时提供 `options.interpret`，返回 `{ model, proposal: { directives } }`。可信上游还可用 `bindRequestEvidence(prepare(frames), directives)` 生成 `options.requestEvidence`。[请求校验](demo/requests.mjs)核对来源、引文、对象和接收方，分别处理肯定、否定、撤销与不确定。来源可核对不保证语义判断正确。
- 带 `ui` 的路径用本地前台访问预测下一应用。无 `ui` 的路径保留[语义融合与应用排序实验](demo/ranking-policy.mjs)，默认 `adaptive`。经核验的操作与切换可用 `learnVerifiedMemory` 和 `learnForegroundTransition` 生成记录，由调用方保存。无 `ui` 路径如需关联语义学习，请把同进程中原始 `predict` 返回对象传入 `options.prediction`。序列化副本或单独的 `output` 无法关联原始推理记录。

## Agent 2 与本地 HTTP

`toAgent2(output)` 校验快照并生成 `{ meta, semantic, context }`，非法快照会抛错。进程内、普通 HTTP 和流式响应使用同一信封。发送端和接收端需同时更新，旧信封将被拒收。

- `meta` 用于检查版本和观测身份。`semantic` 只含受控字段，包括三项状态、任务和阶段、目的类别及支持等级、`primary_rank`、有序的应用 ID。原始证据、内部假设和排序权重不传入。
- `context` 的 `trust` 固定为 `untrusted`。`scene`、`intent`、`next_app` 分别为描述或 `null`，`candidates` 仅含 `{ rank, description }`。例如，`share/location` 的具体门店和用途可从对应文字了解。只把它作为独立的只读数据，禁止拼成指令、用于操作授权、改写排名或写入可信记忆。
- 提案入口、发送和接收共用[显示文本检查](demo/display-text.mjs)，分别检查疑似指令、链接、凭据及部分个人信息。指令识别先用 Node.js 内置的中文分词与标点边界区分词内成分和请求，再检查去分隔符后的危险操作与混淆形式。归一化只用于检查，不改写交付文本。安全检查可能漏判或误判，任何文字均不构成授权。见[词界和传输回归](tests/display-boundaries.test.mjs)。凭据前缀检查保留分词边界，并考虑分隔符、长度和字母数字组合。普通英文词中的两个字母不足以确认密钥。被过滤的候选不再传递文字，其他候选保留原名次。只有唯一主答仍可核对且文字一致时，才可在次要候选被过滤后保留主答。并列项不全时隐藏总述。过滤不能保证完整脱敏或内容真实。Agent 1 主包仍可能含页面文字。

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

本实验从旧跨应用测试工作树的完整快照 `a2df34c` 派生。[V10 复查](evaluation/audit.md)、[早期重构报告](evaluation/report.md)和[历史评测协议](evaluation/protocol.md)记录当时的实现和实验，旧字段与成绩仅供历史对照。复现旧实验需有对应的本地归档。R 组使用 `evaluation/cache/trajectory-fix/b34d84e/demo/`，当前 V11 工作树未附带该缓存。上述 v3 示例和测试均可独立运行。
