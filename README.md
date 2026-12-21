# Agent 1 核心版

根据同一会话的观测帧识别当前任务和意图，预测下一步行为、操作和前台应用，并向 Agent 2 提供语义快照。运行时仅需 `demo/`，沿用原导入路径。Node.js 24，无第三方依赖。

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

## 语义记忆

默认模式兼容原有标准词表和历史。传入 `semanticMode: 'enhanced'` 可启用扩展词表，配合默认的 `semanticFusion: 'adaptive'` 使用语义历史调整下一应用排序。

- 任务与意图都需要有效事件引用。任一项证据不足、缺少支持等级或由规则改写时，跳过语义重排和语义写入。
- 含 `inferred` 的判断只能参考已核验历史。两项均为 `supported`，且实际切换和回执通过校验时，`learnForegroundTransition` 才能写入分级语义记忆。
- 增强模式单独积累语义记录。旧记录仍可用于应用访问统计，已核验的控件证据独立生效。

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
