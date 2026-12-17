# Agent 1 · 分层行为预测

[真机报告](report.html)　[路线入口示例](agent2-route.json)　[仅类别示例](agent2-category.json)　[推理实现](../../demo/hierarchy.mjs)

## 异步影子采集

[V7 配对实验](../../evaluation/下一应用与控件语义.md) 用 `node.exe evaluation/paired-device.mjs` 离线复算已归档的 14 段真机记录。需要重新采集时，`node.exe device/hierarchy/paired.mjs` 会从桌面启动时钟，点击功能页，切换至计算器或桌面，最后恢复起始时钟页并返回桌面。脚本只使用本地预测，两种排序在发出切换指令前完成。原始回执保存在独立的 `shadow-runs/paired-*` 目录。

`--shadow` 按预定间隔操作测试手机。每次冻结当前语义轨迹，使用 `demo/engine.mjs` 的 `predict` 和 `validation/memory.json` 中的 36 条模拟历史发起推理。点击仍由原脚本决定，不等待预测。省略 `--shadow` 保留原归档流程。

以下命令会实际操作已连接的测试机。先配置 HDC 和模型环境，复用旧工作台时按项目说明设置 `AGENT1_REUSE_V1`。可从桌面单独运行其中一条，模型调用失败时脚本也会继续执行计划内操作。

```powershell
node.exe device/hierarchy/tools.mjs clock --shadow --validation --delay-ms=1200
node.exe device/hierarchy/maps.mjs 7 --shadow --validation
node.exe device/hierarchy/videos.mjs 8 --shadow --validation
```

- `--delay-ms` 默认 1000，范围 0 至 10000，从发起推理计至计划点击。影子模式必须明确指定项目。主测地图编号 1 至 5、视频 1 至 4，复测加 `--validation`，地图 6 至 9、视频 5 至 8。工具可选 `clock` 或 `calc`。
- 每次运行写入独立的 `shadow-runs/run-*/results.json`。结束时最多再等 3 秒结算预测。已核验机会中，`ready` 表示版本匹配且先于点击返回，`late` 包含同时返回，`stale` 为观测不匹配，`error` 和 `unfinished` 分别表示失败和未完成。未核验的操作单列。及时命中以全部已核验机会为分母，空答也占分母。
- `arrivalMs` 和 `targetMs` 使用采集机单调时钟，均相对本次请求派发，`lead_ms` 为两者之差（点击减返回）。控件树采集另计 `audit.tree_ms`。这些数据衡量脚本节奏下的预测提前量，尚未测量自然交互、手机原生采集或 Agent 2 策略准备耗时。
- `timely_behavior` 只看完整预测。`timely_combined_behavior` 优先取版本有效且及时的本地行为，缺失时取及时的完整预测。两者共用同一次点击。用 `node.exe device/hierarchy/shadow.mjs --replay <results.json>` 可在同一前缀上重新计时本地路径。

[跨应用评测](../../evaluation/跨应用预测.md) 收录两种点击间隔的实测结果。`node.exe device/hierarchy/foreground-check.mjs` 会在桌面、时钟和计算器间切换，验证前台路径，最后返回桌面。

离线核对可运行 `node.exe --test device/shadow.test.mjs`，只使用模拟设备和已归档的预测。

## 在线链路

1. Runtime 将真实交互与当前可见控件绑定。每帧含应用、窗口、页面版本、实体及可执行动作。
2. 沿用 V3 的目标识别与初始排序。明确目标和已绑定的独立任务优先。已确认的检索提交可在本地完成判断。
3. 按行为聚合相似场景的历史，再从当前可见的控件中选择。排序完成后若列表已变化，降低立即重复相同排序的优先级。从建议查路线时，检查过去同一入口的真实转移。
4. 对结果执行视图校验，绑定意图、控件与后续任务。无法确定具体按钮时，可以单独输出行为类别。

`learnTrajectory(frames, actual, audit)` 仅接受核验后的操作。它把末步和上一步的场景与可选类别放入同一条记忆，避免一个会话重复加票。相同用户、应用、页面和入口路径下的机会才进入统计。类别提权至少需要 4 个独立支持会话，累计占比和按 0.8 衰减的近期占比均需达到 65%。这些是当前实验参数，历史占比不能直接解释为点击概率。

## Agent 2 消费

| 字段 | 含义 |
|---|---|
| `next_behavior.type / label` | 预测的下一类行为，例如查看路线、打开媒体内容、输入内容 |
| `next_behavior.specificity` | `ranked` 表示按具体动作归类，`family_first` 表示先判断类别再选择控件，`behavior_only` 只给类别 |
| `next_behavior.basis / evidence` | 依据及可用的历史支持次数、总机会、近期占比 |
| `next_behavior.action_ids` | 同类别的具体动作引用。只给类别时为空 |
| `next_actions[].behavior_type` | 每个动作各自所属的行为类别，允许前三包含其他类别的备选 |

调用 [canUseBehavior](../../replay/chain.mjs) 判断行为是否仍有效。具体动作走原有的 `canUsePrediction`。两者都检查前台、窗口版本和截止时间。计算器示例中 `prediction_status` 为 `abstained`，按钮层拒答，行为层仍给出 `input`。目标是让 Agent 2 能区分“很可能继续输入”和“知道用户会按哪个键”。

## 怎么复核

真机使用鸿蒙测试手机和 HDC。脚本从控件树提取公开查询与白名单控件，初始模型为本地搜索规则或 deepseek-flash。四个应用覆盖视频检索、筛选、打开内容，地点详情与直接查路线、车次筛选，时钟切换以及数字和小数点输入。地图没有启动导航，时钟没有改动闹钟，计算器已恢复空白。

主测冻结历史的 36 条末步动作，分层初版和 V3 均命中 21/28 类别与 14/28 首选。1 次视频详情无法匹配原题，未计分。修订版从同一批历史提取 15 条查路线与 21 条提交搜索的中间步骤，在新地点和新视频主题上独立复测，时钟调整切换顺序，计算器更换输入数字。复测两版看到相同历史和同一次初始预测。所有脚本都先落盘再点击，成绩不衡量自然使用时的延迟或意图理解准确率。

| 独立复测 | 行为命中 V3 → V4 | 首选命中 V3 → V4 | 前三命中 V3 → V4 |
|---|---:|---:|---:|
| 高德地图 | 5 → 7 / 8 | 4 → 6 / 8 | 8 → 8 / 8 |
| 哔哩哔哩 | 10 → 10 / 11 | 8 → 8 / 11 | 10 → 10 / 11 |
| 时钟 | 4 → 4 / 4 | 1 → 1 / 4 | 3 → 3 / 4 |
| 计算器 | 3 → 4 / 4 | 1 → 1 / 4 | 1 → 1 / 4 |
| 合计 | 22 → 25 / 27 | 14 → 16 / 27 | 22 → 22 / 27 |

在项目根目录运行。前两行用现有归档，不调用模型。后两行需要采集机的原始 HDC 回执，验证时间、控件绑定及后验。

```powershell
node.exe --test demo/hierarchy.test.mjs
node.exe device/hierarchy/render.mjs
node.exe device/hierarchy/audit.mjs
node.exe device/hierarchy/audit.mjs --validation
```

在工作台调用 `POST /api/predict` 时传 `frames` 和 `memory`。可取 [路线输入](validation/records/hm-6-1.json) 的 frames 与 [模拟用户的冻结记忆](validation/memory.json)。不要传入 actual、scores 或后验字段。服务不会将实验记忆自动写入其他用户。
