# Pi Agent 对照

[English](README.md)

隔离 Pi CLI 会话中运行 5 题（每题 2 次）。修复版 `pi-search`（`95c981b`）为 **10/10**、**2,568** tokens/成功（比 `pi-web-search-lite` 0.16.0 少 **50.9%**，比 `pi-web-access` 0.49.0 少 **63.8%**）——仅供参考，不能推断通用速度或成本优势。

## 结果

[逐次记录](results.jsonl)（`node bench/summary.mjs bench/results.jsonl`）。已人工复核答案与引用。

| 组别 | 成功 | 总 tokens | 每成功一次 | 模型回合 | 工具调用 |
|---|---:|---:|---:|---:|---:|
| `pi-search` 原版（`8acd2df`） | 8/10 | 33,741 | 4,218 | 24 | 14 |
| `pi-web-search-lite` 0.16.0 | 10/10 | 52,280 | 5,228 | 20 | 12 |
| `pi-web-access` 0.49.0 | 10/10 | 70,852 | 7,085 | 30 | 21 |
| `pi-search` 修复版（`95c981b`） | 10/10 | 25,676 | 2,568 | 20 | 12 |

**限定说明：**
- **分批运行：** 原版（`8acd2df`）与两对照组同时跑；修复版（`95c981b`）另起 10 个会话复测，未替换原版失败。预检与排错不计入，不推断速度优势。
- **8/10 → 10/10 原因：** 管道输出时 `gh --comments` 缺少原帖；改用 JSON 取原帖和评论（`node bench/github.mjs`）。其余波动来自选工具与在线检索。
- **题目倾斜：** 对 Lite 净节省中 **76%** 来自 `itertools`（目标在文档前部）。去掉后其余 8 次为 **21,331**（`pi-search` 修复版）、**27,734**（Lite）、**45,484**（Web Access）。中文 MDN 反而比 Lite 多约 **26%**。
- **范围限制：** 5 个匿名搜索样本，未覆盖付费 API、长会话或文档尾部定位。

## 复现

> [!WARNING]
> 使用本机 Pi 认证与 `gh` 登录，会消耗模型及搜索服务额度。只加载可信包。

从仓库根目录运行：

```sh
npm ci --prefix packages
cd tests/packages/pi-search
dir=$(mktemp -d)
(cd "$dir" && npm pack pi-web-search-lite@0.16.0 --ignore-scripts --silent | xargs tar xf)
node agent-bench.mjs "$dir/package" ~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js 2 > runs.jsonl
node bench/summary.mjs runs.jsonl
```

<details>
<summary>协议与计量口径</summary>

- **隔离方式：** 每次任务启动全新的 Pi CLI，隔离 cwd、配置和会话，只挂载一个待测扩展，不提供内置工具。
- **运行配置：** Pi 1.11.0，默认 `openai-codex/gpt-6-luna`，`low`。用 `BENCH_MODEL` 切换，`ARM`、`TASK` 可单独指定对照组和任务。每题每轮三组并发。超时 60s；提示最多调用 5 次，另设第 7 个模型回合仍在请求工具时终止。
- **搜索设置：** 使用 Keenable 匿名搜索。Lite 未支持匿名调用，在临时副本中只改 Keenable 端点及请求头，保留原工具、检索参数和正文格式。其他两组直接使用原生匿名接口。各组只开启 HTTP 正文读取和 GitHub 专用处理，未开启远端提取或搜索回退。Web Access 保留默认工具激活策略。网络结果与模型行为可能变化。
- **判分规则：** 任务和初筛规则见 [agent-bench.mjs](../agent-bench.mjs)。必须调用联网工具、满足事实和出处检查；需再核对答案语义和链接，不能只看正则。归档包含回答和工具摘要，不含完整对话或认证。
- **Token 口径：** 所有模型回合的 Pi `usage.totalTokens` 之和（含缓存命中、输入、输出和工具定义，不重复加 `cacheRead`），除以成功次数。失败与重试不从分子中扣除；不同于 API 账单或只比较工具输出。分题数值为每次尝试平均值。

</details>
