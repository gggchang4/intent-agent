# V11 结构化观测接口与证据边界

[引擎接口](../README.md) · [会话状态](v11-state.md) · [输入测试](../tests/v11-observation.test.mjs)

首轮版本 `307b448` 建立了结构化观测、对象关联和模型输入。后续 P0 增加局部活动与跨轮意图核验。当前输入仍使用 `frame.schema_version: 1` 和 `frame.ui.version: 1`，模型请求内的 `observation_version` 为 1。**公开输出已统一为 v3**，带或不带 `ui` 的调用都直接交付 `scene`、`intent`、`next_app`。

## 一条观测如何进入请求

1. 调用方提交同一会话的 1 至 32 帧。每帧包含当时可见的页面和刚刚发生的动作，没有动作时用 `null`。选取可见节点时不得用后续页面、任务答案或人工意见补充当前信息。
2. [观测入口](../demo/observation/prepare.mjs)按 `asOf`、实际可用时间、修订、会话和账号选取前缀。有效前缀内所有帧均含 `ui` 时启用结构化路径，全部缺省时使用基础输入。混用会被拒绝。
3. [界面解析](../demo/observation/surface.mjs)校验字段、上屏关联、输入焦点和几何候选。[任务线程](../demo/observation/task.mjs)另行核对真实控件命中、对象和来源。相同文字不能建立稳定对象身份。
4. [交互上下文](../demo/observation/interaction.mjs)组织 `trajectory`、`current_view` 和 `local_activity`。[内置模型适配器](../demo/model/transport.mjs)再生成实体和控件别名，处理字节预算并序列化请求。`prepare` 可检查本地上下文。若要核对最终发送的提示和正文，需在原生发送前拦截。
5. 模型分别提出场景描述 `scene_description` 和意图候选 `intents[i].description`，各自引用可见证据。场景聚焦当前活动，意图优先概括跨步骤、跨应用的整体目的。每轮给出当前完整候选集，允许不同措辞。可选的内部步骤需要独立核验。可信来源请求可触发本地处理，正在组字时也可能直接回退。存在可解析的来源文本时，完整推理可另行调用请求解析器。

## 原生帧的可选扩展

下面只展示 `ui` 对象。[测试构造器](../tests/fixtures/state.mjs)给出包含 `current_view`、`context` 和事件时间的完整帧。矩形统一使用当前屏坐标 `[左, 上, 右, 下]`，不含右、下边界。

```json
{
  "version": 1, "seq": 1, "revision": 1, "view": "v1", "window": "w1", "app_id": null,
  "kind": "single_tree", "title": null, "size": [1080, 2400], "clock": "image",
  "modal": null, "ime": null, "overlay": [], "keys": [],
  "nodes": [
    [1, null, [0,0,1080,2400], "View", ""],
    [7, 1, [25,70,940,180], "EditText", "TEF", "手冲咖啡", null, "输入关键词"]
  ]
}
```

| 字段 | 含义与约束 |
| --- | --- |
| `seq, revision, view, window, app_id` | 分别与帧序号、修订、当前页 ID、窗口及前台一致。应用未确认时传 `null`，系统覆盖层可标为 `system_overlay` |
| `kind, title, size` | `window` 表示有窗口证据，`single_tree` 只有一棵树。`shifted` 和 `no_window` 分别表示树错位和缺失窗口，二者的节点与键位数组均须为空 |
| `clock` | `ordinal` 只有先后顺序，模型请求省略合成时间。`image` 表示截图时间。`device` 由可信采集端填入，时间来源本身不能证明命中 |
| `modal, ime, overlay, keys` | 弹窗状态、输入法矩形数组、系统遮挡区域、键位。单棵树的 `modal` 和 `ime` 必须为 `null`。键位为 `[节点号, 范围, 文字]`，需有输入法区域依据 |
| `nodes` | 每行依次为节点号、父节点号或 `null`、范围、角色、标志、文字、描述、提示、资源名、说明。末五项可为 `null`，末尾空项可省略。父节点被筛除时保留原编号 |
| 节点标志 | T 点击，L 长按，S 滑动，E 编辑，F 焦点，A 选中，C 勾选，U 未勾选，D 禁用。禁用节点不产生操作候选 |
| `before` | 前一已见页面的 `seq, revision, view, window, app_id`。断帧、修订冲突、账号变化或上屏晚到时停止关联，不取更早帧替代 |
| `point, direction, wait` | 触点参照操作前的屏幕。滑动可记方向，只有一个点时不补轨迹。`wait: true` 要求原生 `action` 为空 |
| `image_bytes, tree_bytes` | 可选，报告前后截图文件和应用树是否逐字节相同，取 `same`、`changed` 或 `null`。不传原图 |

`action.type` 表示已发生的动作，`action.app_id` 取操作前应用。编辑时将输入原文放在 `action.region`，切换时可在此记录请求启动的应用名称。请求启动和实际前台分开核对。公开数据适配器没有设备凭据，不应将样例中的几何候选当成真机命中。

## 从界面事实到三项描述

- **点击与输入。** `before` 指向上一屏，`after` 表示动作后已经看到的页面，最后一项引用 `current_view`。触点先检查系统遮挡和键盘，再比较可操作节点。面积超过屏幕 65% 的大容器仅作区域线索。上屏焦点 `field_before`、实际输入 `input` 和后屏同文编辑框 `field_matches` 分开表示。
- **关联置信度。** `association.status` 取 `verified`、`candidate`、`conflict` 或 `unknown`。设备核验要求连续前驱、可信设备时钟，以及可核对的应用版本、窗口、控件、能力和事件等。空间邻近、跨屏同文和 `after_link` 最多提供线索。即使核实操作对象，也不能据此断定业务成功。
- **节点与差分。** 当前屏保留可见文字、状态、能力、资源名与位置。省略纯布局节点时保留原 `parent`，沿完整链可核对时用 `ancestor` 指向最近的保留祖先，缺失父节点则停止追溯。较早页面按文字、重复位置和状态摘要压缩。差分只描述文字、状态或文件变化。
- **当前活动与用户需求。** [模型提示词](../demo/model/transport.mjs)负责指导场景概括、任务归并与约束保留。场景概括当前活动，意图概括各步共同服务的结果。省略操作过程和非关键属性，保留具体查询及确实影响帮助的要求。偏好需要多次独立行为支持，仍按推测表达。带与不带 UI 的输入共用语义要求，原始编辑和来源原文分别进入 `event.input` 和 `event.source_text`。标有敏感或密码的动作不向模型传送操作原文。屏幕节点、实体、历史仍需上游脱敏。
- **描述与程序字段。** [提案入口](../demo/prediction/description.mjs)独立读取本轮场景和意图正文，不根据动作、词表、数值、引用或支持度判断文字对错。[证据校验](../demo/prediction/recognition.mjs)只约束程序能复用的绑定。模型原句可能包含错误结论，缺答保持为空。下一应用继续使用本地排序和可用应用名。Agent 2 分开接收受控字段及只读、不可信文字，信封不含观测树与轨迹。

## 预算与离线核查

HTTP 轨迹与配置限 64,000 字节，紧凑的 `foregroundHistory` 和 `memory` 数组合计另限 4 MiB。内置适配器对结构化模型用户消息另设 48,000 字节的 UTF-8 预算，不含系统提示和外层协议转义。超限时先移除可选的 `previous_goal`，再移除最早的历史页详情，在模型请求内标记 `omitted_history_views`。保留动作、原始输入和当前屏，仍超限时主请求会在外发前返回 `input_budget`，本地应用判断仍可用。

```powershell
node --test tests/v11-observation.test.mjs tests/descriptions.test.mjs
```

[冻结样本回放](v11-state.md#离线复核与开发记录)可检查原生序列化边界与未来信息隔离。普通 `predict` 配置密钥后可能联网，离线验证使用本地适配器或受控拦截器。历史五栏审核页中的原图和原始文字留在独立评测工作区。
