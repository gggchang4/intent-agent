# Agent 1 重构与回归

2026-12-21 · `refactor/agent1-pipeline` · [使用说明](../README.md) · [归档索引](../evaluation/archive/README.md)

**结论**　重构保留 V8 默认策略。已保存的 1,056 次有效回放逐条比对通过，模型请求、应用排序、完整预测快照和 Agent 2 语义正文均与重构前一致。隔离、引用、超时、过期和错误响应等边界场景单独测试，按修正后的契约验收。

| Git 位置 | 用途 |
| --- | --- |
| `main`、`baseline/v8` | `350e5ba`，原稳定版 |
| `feat/llm-final-ranking`、`baseline/grounded-20261221` | `e0b164a`，重构前保存的完整版本 |
| `refactor/agent1-pipeline` | 从 `e0b164a` 分出，包含分步提交和回归工具。未合并主线或推送远端 |

## 改动与兼容性

- **观测和记忆**　账号变化或退出登录只保留当前账号连续轨迹，禁用归属不明确的个人记忆。任一有效帧关闭个性化时屏蔽个人历史。直连模型和兼容转发按允许字段构造请求。可见文本仍可能含敏感内容。
- **证据和验收**　无效引用不再补写当前帧。规则改写标签按推断处理，缺失直接依据时不保留 `supported`。Agent 2 按账号范围、截点、会话、版本、前台、页面和本地时限验收。账号标记仅供匹配，不能用于身份认证。
- **推理和降级**　[统一流程](../demo/engine.mjs)先发本地预判，随后在同一截点补充语义。普通 JSON 调用继续可用，流式接收需指定 `stream=1`。模型故障返回本地快照和错误码，使用方需检查 `error`。断连会取消推理。轨迹与配置限额保留，历史和记忆共享额外 4 MiB。
- **策略和场景**　[增强语义](../demo/semantic-options.mjs)可搭配统计排序。兼容 `grounded` 组合。[排序选择](../demo/ranking-policy.mjs)、[场景规则](../demo/scenes/policy.mjs)和[快照验收](../demo/snapshot.mjs)独立维护。运行时不依赖回放和训练脚本，旧回放入口保留。18 份旧报告和实验数据移入归档，内容未改。

保持现有提示词、模型、特征、权重、阈值和候选排序算法。36 组提示词组合逐字一致。本轮未引入切换概率预测或新的融合模型。接口仍用 `schema_version=1` 和 `engine_version=8`。

## 回归结果

| 项目 | 结果 |
| --- | --- |
| 不含缓存和密钥的 Git 导出副本 | Node.js 383/383，Python 6/6，零跳过 |
| 静态检查 | 230 个 JavaScript 模块通过未定义引用、未使用变量、重复分支等检查 |
| 本机 HTTP、流式预判和 Agent 2 | 1,056/1,056，含 894 次超过原 64,000 字节限制的请求 |
| V8 默认策略 | 394 条中，首选 194 条，前三 284 条。Hit@1 为 49.24%，Hit@3 为 72.08% |
| 模型最终排序 | 394 条中，首选 193 条，前三 283 条。Hit@1 为 48.98%，Hit@3 为 71.83% |
| 任务连续性与应用依赖 | 连续任务、受控对照与 V8 配对回放均通过 |
| 增强语义消融 | 4,954 份已缓存请求复算通过 |
| 公开数据 | LSApp 的 58 名留出用户、37,516 次切换及策略复现结果与归档一致。Finger 与 Act2 共 739 组不同输入及其输出与冻结版一致 |
| 早期实验和设备存档 | 6 个选参与报告步骤通过，13 份合成报告共 128 条样例复算一致，78 条 HDC 回执核验通过 |
| 工作台 | 已在浏览器验证独立模式选择、本地预判、模拟语义返回、关闭取消、无密钥降级和错误输入恢复 |

1,056 是多种模式的回放次数，包括同一组 394 条观测的两种排序、149 条增强语义入口和 119 条控件树子集。V8 中原先超过请求限制的 336 条现均可通过。真人数据来自 3 名用户、143 个会话。回归使用存档回复和模拟适配器，未调用付费模型、操作真机或新增用户。结果只能说明这些样本的兼容性，不能判断新用户泛化或在线延迟。

## 复现回归

在项目根目录使用 Node.js 24 和 Python 3。基础测试无需额外数据。

```powershell
node --test
python -B -m unittest evaluation.test_prepare
```

具备原评测缓存时，可执行以下只读复核。将路径替换为本机对应的记录目录、迁移前目录和 V8 冻结目录。保持归档使用的模型名 `deepseek-flash`，复核无需 API 密钥。

```powershell
$records = 'C:\dataset\realDada'
$v8 = 'C:\agent1-archives\v8-baseline-20261218-152745'
foreach ($stage in 'fit','run','joint-fit','joint-run','next-fit','next-run') {
  node "evaluation/$stage.mjs" --check
  if ($LASTEXITCODE) { throw "$stage 复核失败" }
}
node evaluation/continuity.mjs
node evaluation/dependency-counterfactual.mjs --check
$previous = 'C:\agent1-archives\pre-app-only-20261218'
node evaluation/dependency.mjs $records $previous --check
node evaluation/lsapp-paired.mjs $previous
node evaluation/llm-final.mjs $records $v8 --check
node evaluation/llm-final-regression.mjs $v8
node evaluation/ablation.mjs $records --check
node evaluation/http-replay.mjs $records --check
```

要逐条比较重构前后的行为，可把已保存的可信基线导出到临时目录。脚本会从该副本加载旧引擎和 Agent 2 投影模块，在本机临时端口回放，不写入新报告。

```powershell
$work = Join-Path $env:TEMP ("agent1-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
git archive --format=zip --output="$work\baseline.zip" baseline/grounded-20261221
Expand-Archive -LiteralPath "$work\baseline.zip" -DestinationPath "$work\baseline"
node evaluation/http-replay.mjs $records --check --baseline "$work\baseline"
```

在保留原 HDC 日志的采集机上，可只读核验已保存的设备回执。

```powershell
node device/feedback/audit.mjs --check
node device/feedback/check-patch.mjs --check
node device/hierarchy/audit.mjs --check
node device/hierarchy/audit.mjs --validation --check
```
