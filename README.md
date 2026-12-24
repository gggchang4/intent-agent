# Agent 1 · V11 结构化观测实验

本分支从 V10 的 `f367349` 派生。运行时仅需 `demo/` 和 Node.js 24，无第三方依赖。引擎版本为 11，快照和 Agent 2 信封版本仍为 1。原有报告记录基线结果，见 [V10 复查](evaluation/audit.md) 和 [原重构报告](evaluation/report.md)。

提供 [结构化观测 `frame.ui`](evaluation/v11-observation.md) 时，引擎按操作前页面、已执行动作、操作后证据组织输入，优先识别当前任务、阶段和用户目的。几何候选与设备核验分开，下一应用仍由原有统计路径处理。未提供 `ui` 的前缀沿用旧输入格式。下文关于下一操作、本地搜索和刷新请求共享的说明适用于旧路径，V11 适用范围和例外见接口说明。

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

## 自然轨迹

1. [会话状态](demo/task-context.mjs) 按可见前缀重建。点击只与前一帧可核对的应用、树、窗口、控件、版本和时间绑定。当前页面提供结果线索。对象引用按类型在本次输入内匿名编号，同名不自动合并。发往内置模型的实体键替换成 `e1` 等临时编号。同一稳定对象只在任务唯一时衔接缺失的任务标识。歧义事件不进入任务证据。结束后的原样刷新保持关闭。两项实体引用冲突时不自动绑定。自定义适配器仍会收到调用方提供的键。
2. 可用 `action.task_ref` 或 `context.task_ref` 区分同一对象上的多件事。任务标识中途缺省时，稳定对象只关联唯一匹配的未结束任务。同一对象关联多个任务或两个任务标识冲突时，保留观察但不作为任何任务的证据，不据此取消任务。没有对象线索时仅在当前访问内延续。完成或取消关闭对应任务。快照和 Agent 2 的 `progress.active` 是暂定起点事件号，`progress.suspended` 是可供核对的来源事件号列表。标识只在本次前缀中有效，截断的历史不会凭空恢复。
3. 普通输入默认最多请求一次模型。`action.type = 'edit'` 且 `action.composing = true` 时可只返回本地结果，标为 `deferred: 'composing'`。新截点不再因界面相同而直接空答。原生 HTTP 服务只在完整可见前缀和配置匹配、末帧为连续等价刷新且仍在原时限内时，共享尚未完成的模型请求。新截点独立核验提案并生成快照。已经完成的推理和独立的 `predict` 调用之间不缓存结果，可能增加刷新时的调用量。使用 `options.onForecast` 先消费同一截点的本地快照。无控件或目的难以区分时，仍可给出粗粒度行为。
4. 默认预测只将目录中的可用外部能力名称发给模型，不上传完整目录或排序。若 `installedApps` 和 `appProfiles` 都已提供，且与首选操作关联的各目标都需要同一项外部能力、首选动作与连续对象证据一致、目录中只有一个外部提供方，冷启动时可将该应用提前。当前应用已声明该能力、有未完来源、已观察历史或控制证据时保留原有排序。诊断见 `transfer`。序位权重不可作概率使用。切换时机仍以会话中确实会发生下一次切换为条件。

当前任务描述正在做的事。顶层 `actions` 独立预测用户紧接着的操作。任务未知时仍可以有行为和动作。若多个目标同等可信，`intent_candidates` 保留各自与步骤的关联，`intent` 为空。由多个目的共用的首选操作无法确定后续任务时，使用 `conditional_tasks`。未验证的目标不能据此写入分级语义记忆。

## 推理边界

- [观测](demo/observation.mjs) 先按时间、版本和账号截取可见前缀。[能力适配](demo/capabilities.mjs) 将操作映射为行为。新控件可通过 `targets[id].behavior` 声明已知行为类别，原有操作码优先。未识别控件仍可作为动作候选。
- [请求证据](demo/requests.mjs) 由仍有效的对话、复制内容或指令与当前对象关联。用稳定引用和对象名称限定作用范围，不依赖一组固定的中间操作。仅凭文本不会在本地判定用户明确要求了某项操作。
- [意图校验](demo/intents.mjs) 接收 0 到 3 个目标。明确排除或撤回的目标及其独占操作会被过滤。更换接收方标签需要对应的独立肯定证据。同一对象的后续确认可以更新约束，任务结束或取消会使先前证据过期。新提案与快照回放都要经过校验。[排序](demo/refine.mjs) 保留其他有效目标及其共享控件。
- [应用预测](demo/foreground.mjs) 单独计算下一款不同前台的条件排序。它与下一次点击、即时前台、后续任务各自独立。

## 请求证据

默认 `predict` 遇到可关联的来源文本时，会并行请求行为预测和语义解析，共用超时预算。解析器只看到来源文本、对象及可用动作语义，不读取预测结果、控件排序或个人记忆。此时通常调用模型两次，`tokens` 汇总两次返回的用量，`interpretation` 标明解析状态和有效条数。普通轨迹不增加解析调用。

解析结果按事件号、原文片段、对象、动作、对象类型和接收方核对。只有明确肯定且与预测证据相符的请求才可保留 `supported`。若只有解析器识别出一个肯定目标，且对象引用一致、控件唯一、没有竞争首选操作或接收方冲突，可补入 `inferred` 候选。该候选不会自行创建任务或分支。不确定的读数最多能保留预测器已提出的相关步骤。两个调用默认使用同一个模型，仍可能共同误读原文。事件号和引文只能证明来源存在。

自定义预测适配器不会隐式联网。可通过 `options.interpret(input, features, signal)` 提供独立解析，返回 `{ model, proposal: { directives } }`。每项包含 `seq`、`quote`、`entity`、`action`、`object_type`、`target` 和 `state`，状态为 `affirm`、`deny`、`withdraw` 或 `uncertain`。缺少解析时，受影响的自报意图至多保留为推测，无法保证过滤冲突操作。同步的 `prepare` 和 `assemble` 也有此限制。

接收方的类别和身份分开校验。解析器用 `reference` 标注回指（`prior`）、另有所指（`distinct`）或未知（`unknown`）。只有同一对象恰有一个有效来源时，程序才自动解析回指。上游也可用 `recipient_seq` 明确关联具体会话事件，或用 `target: 'source'` 指向本条消息的来源。仅有接收方类别不足以恢复某个具体会话。

若上游已有可信的结构化观测，可在进程内用 `bindRequestEvidence(prepare(frames), directives)` 生成 `options.requestEvidence`，两个函数均从 `demo/engine.mjs` 导出。绑定用于识别账号、会话、来源修订和对象变化，不提供身份认证。仅当观测明确肯定一项目标且对象、控件和来源依据都可核实时，才允许直接走本地请求路径。局部请求不会自动确定当前任务和阶段。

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
- 自定义适配器使用实际候选键。内置模型边界将控件临时编号为 `K1` 等，返回后还原并复核。可选的 `behavior` 是行为类别。独立后续任务用 `next` 提交 `via`、`transition`、`type` 和 `evidence`。恢复还要给出仍有效且被引用的 `seq`。需外部应用接手时，在相应目标的 `requires` 填可见能力。
- 仅有编号不能证实意图。强支持要求独立的肯定请求，或在已匹配的旧控件上观察到与动词、对象类别、引用和接收方一致的操作。后者依赖提供方提供标准语义的 `operation`、实体 `type` 和可选的 `recipient_type`，不能证明未观察到的动机和未来结果。没有独立证据时保留推测。
- `supported` 优先于 `inferred`。同级竞争时 `semantic.intent` 为 `null`，保留 `intent_candidates`。每条候选中的 `action_ranks` 指向 Agent 2 去重后的操作，`object_rank` 只在当前快照有效。候选不含对象原文和模型理由。
- 旧适配器仍可提交单个 `intent`，与 `intents` 互斥。旧标签无法覆盖新组合时，兼容字段为 `other`。旧单标签提案保留标准词表与增强词表之分。新协议使用统一词表，`semanticMode: 'enhanced'` 额外启用观测、词义说明和推理提示。[旧分支与标签](demo/legacy.mjs) 用于兼容旧调用方、绑定请求和展示，内置预测器不消费这些预制分支。旧回复的回放结果不能代替在线评测。

## 个人记忆

- 已核验的控件偏好要求同一账号、应用、版本、页面和操作上下文。跨应用比较已发生的动作、对象角色和当时的选择机会，只参考在多个应用、多个独立会话中得到支持的行为类别，在没有具体动作时输出 `behavior_only`。不会跨应用选择控件或确认目标。
- 默认 `semanticFusion: 'adaptive'`。任务和唯一目标均有有效证据时才可使用分级语义历史。推测只读，直接支持还需后续真实切换及核验回执才能学习。并存候选、未知语义、过期证据和回放快照均不能写入分级语义记忆。
- 组合语义、旧分级标签和旧未分级标签分别检索。既有应用访问记录和独立核验的控件证据仍可使用。实际行为由调用方核验，预测结果本身不充当真值。

## 可选的本地 HTTP 服务

用 `node demo/server.mjs` 启动，读取本地配置时可用 `node --env-file=.env demo/server.mjs`。服务只监听 `127.0.0.1`，默认端口 `8766`，可用 `AGENT1_PORT` 修改。

| 接口 | 返回 |
| --- | --- |
| `POST /api/forecast` | 本地快照 |
| `POST /api/predict` | 完整推理结果。加 `?stream=1` 按行返回 JSON，先发 `forecast`，再发 `result` 或 `error` |

默认服务在推理期间复用输入相同的请求。同账号、同会话的更新截点可以取消旧推理，其他冲突返回 429。直接调用 `predict` 时由调用方通过 `signal` 管理并发。

两者都接受包含 `frames` 的 JSON 对象，可加 `include=agent2` 查询参数。请求需带同源 `Origin` 和 `Content-Type: application/json`。以下 PowerShell 示例无需密钥。

```powershell
$base = 'http://127.0.0.1:8766'
Invoke-RestMethod -Method Post -Uri "$base/api/forecast?include=agent2" -Headers @{Origin=$base} -ContentType 'application/json' -InFile 'tests/fixtures/forecast.json'
```

[旧版适配](demo/legacy.mjs) 集中处理旧摘要作用域、旧分支和兼容文案。内置模型不接收按操作码预设的任务分支。自定义适配器与带旧摘要或结构化请求证据的调用仍有兼容逻辑。既有去向实验模式按需启用。历史工具和报告保留在 `refactor/agent1-pipeline` 分支。

[评测协议和复测方法](evaluation/protocol.md) 单独列出了需要本地缓存或模型凭据的项目。日常回归仍只需 `node --test`。
