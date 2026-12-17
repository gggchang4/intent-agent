# Agent 1 · 手机端意图预测的数据与方法

2026-12-16　·　[真机对照](../device/hierarchy/report.html)　[公开数据实测结果](../research/public_baselines.json)　[复现代码](../research/public_baselines.py)

**优先接入 FingerTip-20K、Act2Intention、Mobile Task Annotation 和 LSApp。** 四者分别检验当前意图、意图转移、任务边界和下一应用。要训练屏幕内的具体控件排序，再补 AndroidControl 和项目自己的鸿蒙控件树。

本轮独立真机复测中，27 次有 25 次判对行为，只有 16 次点中首选控件。新增的两个首选命中全部来自高德。需要单独解决三个问题。

- **记忆何时应该让位。** 15 次路线入口历史帮忙纠正 3 次，也让“北京海洋馆”从正确的查看详情改成查路线。应当同时采集相同页面、相近地点、相反目的的轨迹。
- **用户是否仍在同一个任务里。** 一次跨应用跳转可能延续任务，用户也可能一直待在同一应用中改换目标。
- **下一步需要预测多细。** 用户继续输入、筛选或打开媒体，对下游已有价值。候选不明确时，行为级预测可以独立使用。

## 1　先用公开数据验证问题

我实际读取了以下四套公开文件，在本地按时间做回放，仅保存聚合统计和来源指纹。前三行是简单历史基线，未调用 Agent 1 或大模型。每行预测目标不同，准确率只在行内比较。

| 数据与预测目标 | 可计分次数 | 沿用上次 Top 1 | 个人频次 Top 1 | 一阶转移 Top 1 | 频次 → 转移 Top 3 |
|---|---:|---:|---:|---:|---:|
| [FingerTip](https://github.com/tsinghua-fib-lab/FingerTip-20K/blob/main/total.csv) 下一条记录的意图类别 | 19,585 | 16.27% | **22.49%** | 22.01% | 47.93% → 45.10% |
| [Act2Intention RR OOD](https://github.com/npuNancy/Act2Intention/tree/main/data/trajectory/test/RR_test_ood) 下一条记录的事件标签 | 1,611 | 51.40% | 48.17% | **52.39%** | 78.27% → 79.70% |
| [LSApp](https://github.com/aliannejadi/LSApp) 会话内下一个不同应用 | 156,487 | — | 37.18% | **41.23%** | 66.28% → 69.16% |

**转移记忆的作用取决于数据粒度和时间。** FingerTip 上，标注记录间隔不超过 30 分钟时，转移与频次的 Top 1 分别为 23.15% 和 21.98%。更长间隔下变为 19.85% 和 23.46%。这个分组用了事后实际间隔，只用于分析。线上应使用截止预测时已经过去的空闲时间，不能预知未来的间隔。

**平均值会掩盖个体差异。** Act2Intention 的这 10 个文件中，按人等权时，一阶转移为 53.26%，沿用上次为 53.43%。按记录加权的微弱优势没有在用户均值上保持。上线前应同时报告两类均值和每用户的增减分布。

### 应用切换能否替代任务边界

[Mobile Task Annotation](https://mobile-task-annotation.github.io/data.html) 的 Logs_Info.csv 实读 20 人、3,558 条、1,414 个任务实例。按用户解析两种时间格式，先组成 3,538 对原始相邻事件，再排除 1,721 对顺序不清和 48 对应用标识缺失的记录。

| 1,769 对可判定事件 | 同一任务 | 不同任务 |
|---|---:|---:|
| 应用变化 | 390 | 879 |
| 应用不变 | 461 | 39 |

应用变化时仍有 **390/1,269 即 30.7%** 留在同一任务。应用不变时也有 39/500 切换了任务。全部按分钟去歧义，跨应用延续比例降为 194/849，即 22.9%。样本筛选会影响比例，两种处理都支持将应用变化和任务边界分开判断。[标注说明](https://mobile-task-annotation.github.io/)表明标签来自众包人员的判断。

### 复现实验口径

- 每人最初 5 条用作历史，此后逐条先预测再揭示标签。频次按个人以往的标签计数排序。一阶转移按上一个标签之后出现的类别计数排序，未覆盖的候选用个人频次补齐。并列保留历史首次出现顺序。
- FingerTip 按用户和采集时间排序。Act2Intention 使用真实组 RR 的 10 个 OOD 文件，按文件内时间排序，读到 1,661 条事件、16,725 步、23 种 event 值。实验假设过去的标签已知，包含跨长间隔的记录。真实运行还要评估历史由模型估计时的误差累积。
- LSApp 作者[预处理脚本](https://github.com/aliannejadi/LSApp/blob/master/data_prep.ipynb)将 3,658,589 条原始日志合成 599,635 个交互段。本实验使用原 TSV 的会话标识，选取 Opened，遇 Broken 或同秒多个不同目标即断开，合并连续相同应用，排除当前应用。225,463 条保留记录中，282 人有足够可评分转移。该任务以之后确实发生一次切换为条件，未估计会不会切换。
- 复跑命令为 `python research/public_baselines.py`。仅依赖 Python 标准库和网络。脚本读取官方文件，不保存原始轨迹。此处结果属于项目自定义验证，论文原始划分与指标另计。

## 2　数据集怎么选

### 主线数据

| 优先级 | 数据和当前可用性 | 对 Agent 1 的用法 |
|---|---|---|
| P0 | [FingerTip-20K](https://github.com/tsinghua-fib-lab/FingerTip-20K) 的 total.csv 已核验 20,000 条、83 个用户标识、482 种 app 字段值、42 类意图。[完整包入口](https://www.kaggle.com/datasets/qinglongyang/fingertip-20k/data)包含截图、XML、操作和问卷，未验证整包下载 | 以用户自述意图为目标，在每个前缀识别当前任务和意图。CSV 单独适合实验个人规律，单屏控件定位需完整包。app 字段取值数不等于安装包数量 |
| P0 | [Act2Intention](https://github.com/npuNancy/Act2Intention/blob/main/DATA.md) 提供匿名处理轨迹、识别与预测的预处理脚本和训练文件。仓库目录实查 150 个轨迹 JSON，未开放原始手机日志 | RR 先做真实轨迹评测，RG、GG 扩充稀有分支。将已完成事件的序列与当前未完成动作前缀分开。测试前移除当前和未来的 event、intent、动作描述答案及全程画像 |
| P0 | [Mobile Task Annotation](https://mobile-task-annotation.github.io/data.html) 有时间、应用、用户、任务实例。来自 [UbiqLog](https://archive.ics.uci.edu/dataset/369/ubiqlog%2Bsmartphone%2Blifelogging) 子集 | 分别测继续、新任务、被打断后的恢复。Task_ID 只当真值。与 UbiqLog 去重，避免相同用户进入训练和独立测试 |
| P0 | [LSApp](https://github.com/aliannejadi/LSApp) 官方压缩包已解析，原始事件覆盖 292 人，其中 291 人有 Opened | 先做切换发生与否，再预测目标应用。可统计个人常用应用、近期返回、时段与转移，缺少页面控件与自述意图 |
| P1 | [AndroidControl](https://github.com/google-research/google-research/blob/master/android_control/README.md) 有 1.5 万余演示、833 个应用、截图、无障碍树与动作。已核到[官方分片](https://console.cloud.google.com/storage/browser/gresearch/android_control)，未下载整库 | 验证树压缩、动作到可见控件的绑定和候选召回。高层目标和每步指令都必须从在线输入移除。Android 到鸿蒙还需真实应用迁移测试 |
| P1 | [AIX / MobileIntent-16K](https://arxiv.org/abs/2612.06724) 报告 16,388 条轨迹、81 个场景和 205 个应用。尚未确认整库公开下载 | 沿用控件区域归并与语义动作方法。将完整轨迹的意图抽取改为按时点识别，保留查询对象、页面、操作和变化证据 |

### 个性化、反例和长历史

| 数据或项目 | 最有价值的部分 | 使用边界 |
|---|---|---|
| [AndroidIntent / PersonalAlign](https://github.com/iLearn-Lab/ACL26-PersonalAlign) | 775 个偏好意图、7,915 个动作、215 个例程意图。分开测“通常走哪条路径”和“在这条路径里怎么选” | 基于 FingerTip 的历史，按来源去重，含糊指令会提供额外目标信息 |
| [KnowU-Bench](https://github.com/ZJU-REAL/KnowU-Bench) | [论文](https://arxiv.org/abs/2604.08455)有 42 个通用、86 个个性化、64 个主动任务。可比较真实匹配历史、错用户历史、噪声和空历史 | Android 模拟环境和设定画像，适合可重复的压力测试 |
| [MemU-Bench / AppMem](https://github.com/ZJU-REAL/MemU-Bench) · [数据](https://huggingface.co/datasets/vagrt/MemU-Bench-data) | 118 个任务分为 71 个短历史与 47 个长历史。先看检索是否找回关键操作，再测排序 | 原任务有含糊请求，不能直接拿任务成功率评价被动预测 |
| [PIRA-Bench](https://arxiv.org/abs/2603.08013) · [文件](https://huggingface.co/datasets/Yuxiang007/PIRA-Bench-data/tree/main) | 连续界面中的交织任务、纯噪声和不同画像。可评估暂停、恢复、无目标浏览时的误报 | 手机和桌面分开统计，主动建议与实际点击属于不同标签 |
| [ProactiveMobile](https://github.com/xiaomi-research/proactive-mobile) · [中文数据](https://huggingface.co/datasets/xiaomi-research/ProactiveMobile/tree/main) | 发布版 3,658 条、61 个 API，含多解。可用文本样本测试多候选、何时不建议动作与误触发率 | 仓库标明 CC BY-NC-SA 4.0。用作非商业研究评估，部分图像依赖上游来源 |
| [LUNAR](https://arxiv.org/abs/2608.05246) | 用跨应用生活事件合成稀有组合，测试一个意图是否跨域连贯 | 合成日志与个性化回答任务。单列压力测试，不并入自然行为分数 |

### 需要应用时长、环境或跨用户先验时

- [LiveLab](https://yecl.org/livelab/traces.html) 的 appusage.sql 给出应用和时长，可用于复访间隔与停留预测。设备及应用生态较老，迁移前需用本地数据校准。项目限制原始数据再分发。
- [UbiqLog](https://archive.ics.uci.edu/dataset/369/ubiqlog%2Bsmartphone%2Blifelogging) 有 35 人约两个月的使用及环境日志。适合逐组移除时间、活动和网络等信号，测边际增益。
- [清华 App Usage](https://fi.ee.tsinghua.edu.cn/appusage/) 有一周、1,000 人的应用使用与时空记录。由网络元数据推断，适合群体先验研究，不能将一次流量事件直接标成前台打开。
- [K-EmoPhone](https://zenodo.org/records/7606611) 的[论文](https://www.nature.com/articles/s41597-023-02248-2)描述应用事件和情境感知数据。访问受限，适合后续检验情境是否能区分同屏不同目的。

## 3　可以直接借鉴的开源方案和论文

### 先判断历史是否适用于当前页面

[ExpActivator 论文](https://arxiv.org/abs/2609.33304)和[代码](https://github.com/fyzhang1/ExpActivator)把找到相似经验与决定该经验是否适用分开。[PersonalAlign](https://arxiv.org/abs/2601.09636)区分偏好与例程。建议在 Agent 1 的原始排序和历史重排之间增加一次选择，结果可为采用、只补备选、忽略。

对高德的“路线”和“详情”同时保留候选。只有历史包含两种机会且当前实体类型、前序操作、场景与习惯吻合时，才提高路线排序。仅有定向采集的 15 次路线时，应把它作为有偏的先验。按用户记录每次启用记忆纠正多少首选、误改多少首选。

### 让行为类别和控件定位分别学习

[Zhou 与 Li 的移动点击研究](https://arxiv.org/abs/2108.05342)用同屏控件和历史点击建模动态候选。工程首版可以用 [LightGBM 排序器](https://lightgbm.readthedocs.io/en/latest/pythonapi/lightgbm.LGBMRanker.html)，将同一时刻的可见控件作为一个排序组。

候选特征包括可执行操作、树区域、相对位置、实体与查询的匹配、是否刚执行、结果是否变化、同类历史偏好和跨应用来源。未选中控件只作为同组相对负例。实际点击未召回时先计候选遗漏，避免把整页当作训练负例。先看候选召回，再看候选已召回时的 Top 1 和 MRR。

### 任务连续性与用户记忆分开更新

[Identifying Tasks from Mobile App Usage Patterns](https://www.pelleg.org/hp/download/tasks.pdf)区分相邻事件的边界和不同片段的同任务关系。[LongNAP](https://arxiv.org/abs/2603.05923)展示了长历史下的下一步预测，[NAPsack](https://github.com/GeneralUserModels/napsack)可参考事件聚合与标注。未确认论文中的完整手机日志开放下载。

保留一个当前任务和少量暂停任务。新事件先与当前对象、来源会话和等待中的目标匹配，再决定延续、切换或恢复。已核验操作可及时更新个人偏好，未确认的推断只留在当前任务上下文。可用 [River 的 ADWIN](https://riverml.xyz/latest/api/drift/ADWIN/) 监测长期误改率变化，和现有固定衰减策略做对照。

### 下一应用和大致停留时长独立评测

[What and How Long](https://arxiv.org/abs/2106.01490)联合预测下一应用和停留时长。[清华动态超图代码](https://github.com/tsinghua-fib-lab/Mobileappusagepredict-dynamicgraph)和 [MISApp](https://arxiv.org/abs/2603.21653)可用于比较时空群体先验与多跳会话关系。先保留本次个人频次与一阶转移两个简单基线，复杂模型需在新用户、长间隔和稀有应用上分别证明收益。

## 4　下一轮实验顺序

1. **先测历史误改。** 同一用户、同一界面分别走查看详情和直接查路线，地点类型交叉平衡。比较空历史、正确历史、错配历史、过时历史。冻结用户和日期切分，评估首选净收益、误改率及置信度校准。
2. **再测任务边界。** 用 Mobile Task Annotation 做相邻边界与跨片段恢复，补采聊天 → 地图 → 原聊天，以及在同一应用中改换任务的鸿蒙轨迹。报告边界 F1、恢复命中率和检测延迟。
3. **最后上控件排序器。** 从 AndroidControl、FingerTip 和本地树构造截点。仅保留预测时可见的内容，控制同任务、同应用模板的跨集合重复。按输入覆盖、候选召回、类别、控件和任务转移逐层计分。
4. **补上真实时序。** 用自然速度的回放或经同意的被动记录，在每个前缀冻结输出，记录首次稳定识别时间、后续反转次数和真实点击前可用比例。30 秒只作为可调统计窗口。分别报告仅类别可用、控件可用、全部拒答三种覆盖率。

这四项都以 Agent 1 的行为和意图输出为终点。资源策略收益需要另做下游实验。
