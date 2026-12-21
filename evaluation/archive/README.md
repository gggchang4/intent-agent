# 评测归档

文件按生成它们的实验分组。共迁移 18 份 JSON，原文件名和字节内容保留。模型参数仍放在 `demo/*-policy.json`，各实验入口与工作台报告地址保持原样。

| 实验 | 归档数据 | 复现入口 |
| --- | --- | --- |
| 合成轨迹 | [demo](demo/) 中的初版主测、留出与 V2、V3、V4、V6 结果 | [13 份报告评分测试](../../demo/score.test.mjs)覆盖这里的 10 份和工作台中的 3 份 |
| 个人记忆 | [sequence](sequence/) 中的固定参数、开发集和留出结果 | [说明](../README.md) · [报告](../report.html) · `fit`、`run` |
| 联合推理 | [joint](joint/) 中的参照参数、开发集和留出结果 | [说明](../联合推理.md) · [报告](../joint.html) · `joint-fit`、`joint-run` |
| 下一步预测 | [next](next/) 中的开发集和留出结果 | [说明](../下一步预测.md) · [报告](../next.html) · `next-fit`、`next-run` |

工作台仍直接读取 [first-run、report-v7 和 holdout-v7](../../demo/results/)。V7 文件用于缺少 V8 报告时的回退。[档案读取器](demo-reports.mjs)仅供测试使用。

当前应用排序与语义实验保留在 `evaluation/`，可从 [V8 配对评测](../下一应用配对评测.md)、[模型最终排序](../../doc/Agent%201%20大模型最终排序与%20V8%20配对评测.md) 和 [增强语义消融](../../doc/Agent%201%20语义识别与第三应用预测消融评测.md) 进入。

在仓库根目录执行 `node --test demo/score.test.mjs` 可复算合成报告。其余三组实验需要对应的数据缓存，使用 [只读复核命令](../../doc/Agent%201%20重构与回归.md#复现回归)。
