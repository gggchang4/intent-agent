# V11 会话状态与三项独立交付

[返回接口说明](../README.md) · [结构化观测](v11-observation.md) · [会话实现](../demo/session.mjs) · [假设管理](../demo/hypotheses.mjs)

会话状态适用于可见前缀中每帧都含 `ui` 的输入。无 `ui` 的调用和结构化调用都交付 v3 快照，只有结构化路径维护下文的跨轮假设。调用方仍需逐次提供可见前缀，采集和触发方式由上游决定。

## 一次聚餐选址的三轮观测

先在群聊讨论周末聚餐，再切换到地图。下表展示[离线模拟](v11-output-example.mjs)经 JSON 传输后 Agent 2 收到的内容。三轮的 `primary_rank` 都为 1。若会话继续切换应用，三轮本地预测都指向 `chat`。

| 当前场景 | 本轮意图 | 意图依据 |
| --- | --- | --- |
| 用户正在查看松风餐厅的详情。 | 用户可能想为周末聚餐挑选餐厅。 | `[1, 3]` |
| 用户正在查看松风餐厅的评价。 | 用户可能在找适合周末聚餐的餐厅。 | `[1, 3, 4]` |
| 用户正在查看松风餐厅的环境。 | 用户可能想选一家适合周末聚餐的餐厅。 | `[1, 3, 4, 5]` |

在仓库根目录执行以下示例。模型每轮只看到截至当时的观测，模拟适配器预先给出一份完整判断。`node evaluation/v11-output-example.mjs --macro --trace` 还可对照旅行规划和项目汇报。

```js
import { createPredictionSession, predict } from './demo/engine.mjs';
import { macroExamples } from './tests/fixtures/macro.mjs';
import { respond } from './tests/fixtures/state.mjs';

const sessionState = createPredictionSession();
for (const { frames, reply } of macroExamples[0].turns) {
  const { output } = await predict(frames, [], respond(reply), { sessionState });
  console.log(output.scene.description, output.intent.description, output.intent.candidates.length);
}
sessionState.reset();
```

## 状态归属与更新时点

- 进程内的 `predict` 默认相互独立。同一条连续活动流可复用一个 `sessionState`，不同用户、并行任务和独立回放应分开创建。无 `ui` 的完整推理若带同一句柄，会重置其中的结构化状态。
- [原生 HTTP 服务](../demo/server.mjs)每个实例维护一条活动流。请求体不接受外部状态句柄。独立并行流可使用不同服务实例或独立的进程内会话。
- `forecast(frames, { sessionState })` 可推进观测版本并处理失效条件。同一截点的重复本地预判不会抢占进行中的语义推理。`prepare` 和同步 `assemble` 用于检查单个截点。
- `sessionState.inspect()` 返回本地诊断副本，包含 `observation_id`、`hypotheses` 和 `changes`。假设编号仅在当前会话中使用，勿将其等同于快照内的候选或对象编号。调用 `reset()` 会清除内存状态，使旧响应失效。

## 从观测到结果

1. [观测入口](../demo/observation.mjs)按时间、修订、会话和账号选取前缀。[交互上下文](../demo/interaction-context.mjs)统一记录操作前页面、已发生事件和后屏变化。局部活动与应用任务线程分别维护。前台未知时可以保留连续可读的页面证据，不能凭页面文字创建应用访问。
2. [局部活动](../demo/activity.mjs)限定可引用事件。场景必须引用当前范围内的证据，并关联最新观测或同源刷新。意图至少引用一条当前范围内的依据，额外来源须能核对。裁去的历史页面不能单独支持新的判断，保留下来的动作仍可提供证据。
3. 会话先认领新的观测版本，再运行推理。账号、会话或历史读取权限变化会隔离状态。历史修订、窗口截短或旧前缀不再吻合时按当前前缀重建。过期结果不能覆盖新状态。
4. [本地应用预测](../demo/foreground.mjs)独立给出同会话下一款不同应用的排序。结构化路径不接受模型改写应用顺序，也不将语义候选写入应用切换学习记录。
5. 模型接收本轮可见事实和允许使用的记忆。上一轮假设、描述、证据等级和解释不会自动写入下一轮提示。模型可在每个意图的 `conflicts` 中引用反证事件，程序按作用范围检查。
6. [提案校验](../demo/recognition.mjs)分别处理场景和目的，再按当前完整判断更新会话。[输出层](../demo/output.mjs)生成三项描述与结构化字段。模型失败时可保留重新核验后仍有效的目的。场景回退要求同一观测或连续等价刷新。旧操作、记忆引用和授权均不随假设继承。

## 内部状态的用途

[公开入口](../demo/engine.mjs)的预判、同步组装、流式预判与完整推理都由 [present](../demo/output.mjs)生成同一份三项结果。模型提案在[管线](../demo/pipeline.mjs)集中校验描述，更新会话时只重新检查变化的证据、请求和时效。Agent 2 接收外部传输，所以单独检查信封。

内部保留与具体控件关联的操作和条件任务，供[证据绑定与恢复](../demo/proposal.mjs)、[历史偏好](../demo/refine.mjs)和[无 UI 的应用排序](../demo/ranking-policy.mjs)使用。旧适配器的快照只用于受检回放，不能提供可信描述。对外不交付下一动作、条件任务或全局预测状态。程序按需要读取场景、目的和下一应用各自的状态。

## 假设如何变化

| 观测或变化 | 处理 |
| --- | --- |
| 新的独立依据 | 当前候选集取代旧判断，之前未再次提名的活跃候选退出。仅在同一作用范围、原文及动作匹配时可延续证据 |
| 新观测上明确给出空集 | 停止沿用，后续失败也不恢复已退出的目的。只有反证的提案按其作用范围撤销 |
| 等价刷新或重复推理 | 同源观测只计一次。无新依据时保持原有分歧，不能借重复猜测提高证据等级 |
| 检索条件改变 | 暂停不再适用的旧假设。无对象绑定时，新判断要与旧依据有联系才能合并 |
| 切换应用 | 暂停旧活动。恢复时要求任务或对象引用可核对，且应用观测连续 |
| 同名对象或复用的临时编号 | 不自动合并，稳定对象引用须能在当前页唯一定位 |
| 出现反证 | 支持和冲突事件分别保存，冲突未决的候选不交付 |
| 否定、撤销或任务结束 | 在相应范围内撤回或结束。只要来源仍可复核、对象可唯一重定位，先于候选出现的明确否定仍能阻止其进入结果 |
| 历史修订使旧前缀失效 | 旧假设过期，在 `changes` 中标记 `prefix_changed` |

[共享提示词](../demo/model.mjs)要求模型把中间步骤归入同一目标，保留明确查询、限制条件和真正不同的目的。[提案入口](../demo/description.mjs)检查字面事实和来源，不从输入生成目标或替模型追加帧号。每轮涉及数量、金额或时间的意图须自行引用给出这些值的有效事件。核心只写有独立依据的活动或结果。模型可在单独的补充中引用一项重要条件，完整短原文须来自该核心已引用的有效事件。只在本轮显示，补充不参与假设身份、支持等级、撤销或旧结果恢复。

[同轮去重](../demo/intents.mjs)在对象类别、对象绑定、接收方和来源一致时对完全相同的描述只计一次。动作标签有差异时不把未采用的操作或权限移给另一项。同一轮中的两个不同句子即使动作及对象类别相同，也可以并列。模型需要自行合并同义表达。

[跨轮更新](../demo/hypotheses.mjs)把有新依据的有效提案视为当前完整判断。上一轮的句子不会自动加入。改述和目标切换都能直接更新显示，无需程序判断两句话是否同义。相同原文可以帮助定位旧证据或精确撤销，改述不自动继承旧依据与证据等级。当前轮漏报仍有效的次要目标时，程序也不会主动补回。模型失败时只保留经复核仍有效的判断，已被替换的候选不会复活。整组新意图校验失败时不消耗新观测，后续可在同一截点纠正。内部 ID 可随改述变化，不代表用户目标数量。

对外最多给出三条意图候选。程序核对明确肯定的请求或已验证的同类操作后，才可能保留 `supported`。触点位置、后屏同文和操作目标命中都不足以证明业务成功。

## 接收 v3 快照

- 读取 `output.scene`、`output.intent` 和 `output.next_app` 各自的 `status`、`description` 与结构化字段。场景的 `evidence` 和各意图候选的 `evidence` 都是当前前缀中的事件序号。仅沿用已有依据时附 `origin: "retained"`。主答的文字读取 `intent.description`，其余候选各自带有描述。完整字段见[接口说明](../README.md)。
- `invalid_fields` 可记录局部提案错误，如 `scene.description` 或 `intent.description`。仅补充无效时记录 `scene.detail` 或 `intent.detail`，仍可展示有效核心。某个意图候选或可选操作无效时，仍应检查其他结果。收到 `error: "stale"` 或 `output.superseded: true` 时丢弃该次结果。
- 快照用 `session`、`through_seq`、`revision`、`as_of` 和 `observed` 绑定截点。结构化前缀另有 `observation_id`。历史可能被修订时，消费方可将**当前前缀**的摘要放进 `gate.observation_id`，交由 `readAgent2` 与在途结果比对。只从待验快照复制该值无法检测历史变化。
- [Agent 2](../demo/agent2.mjs)按 `semantic.intent.primary_rank` 引用候选。通过验收后可按原名次读取 `context.candidates` 中的具体诉求。该只读上下文固定标记为 `untrusted`，不参与授权、学习或排序。阅读[接口说明](../README.md)了解过滤规则和接收方法。账号、观测或期限不符时整个信封失效。

## 离线复核与开发记录

```powershell
node --test tests/v11-state.test.mjs tests/descriptions.test.mjs tests/purpose.test.mjs tests/scene-details.test.mjs tests/agent2.test.mjs
node --permission '--allow-fs-read=*' evaluation/v11-state-replay.mjs $env:V11_REPLAY_HTML
```

运行第二条命令前，将环境变量 `V11_REPLAY_HTML` 设为本地原五栏审核页的完整文件路径。此文件不随仓库发布。[离线回放脚本](v11-state-replay.mjs)只读冻结的 C 组入口和请求记录，拦截模型请求，用模拟提案检查咖啡器具、植物提醒和应用切换等案例。加入无关人工字段、参考字段及未来帧后再对照本轮请求，检查输入隔离。本次复核覆盖 8 条轨迹和 52 个截点，共拦截 104 次请求，网络连接尝试为 0。模拟提案只验证处理逻辑，未评估真实模型准确率。

当前状态驻留内存，入口最多 32 帧。窗口截断后无法恢复已不可核对的长任务。该路径未引入视觉读图、长期意图学习或新的调度策略。引用校验只确认来源和作用范围，模型对文字含义的理解仍需另评。
