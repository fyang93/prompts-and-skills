# Pi Agent 对照

[English](README.md)

每次任务启动全新的 Pi CLI，隔离 cwd、配置和会话，只挂载一个待测扩展，不提供内置工具。使用本机 Pi 的认证与 gh 登录；只加载可信包。会消耗模型及搜索服务额度。

## 结果

[逐次记录](results.jsonl) 可用 `node bench/summary.mjs bench/results.jsonl` 汇总。5 题各 2 次。原版（before，8acd2df）和两对照组同时跑；修复版（ours，95c981b）另起 10 个会话完整复测，未替换原版失败记录。单独的预检和定向排错不计入。人工复核了答案与引用。

| 组别 | 成功 | 总 tokens | 每成功一次 | 模型回合 | 工具调用 |
|---|---:|---:|---:|---:|---:|
| pi-search 原版 | 8/10 | 33,741 | 4,218 | 24 | 14 |
| pi-web-search-lite 0.16.0 | 10/10 | 52,280 | 5,228 | 20 | 12 |
| pi-web-access 0.49.0 | 10/10 | 70,852 | 7,085 | 30 | 21 |
| pi-search 修复版 | 10/10 | 25,676 | 2,568 | 20 | 12 |

原版两次都把评论者当成 Issue 作者：管道输出时 gh --comments 缺少原帖。改用 JSON 明确取原帖和评论；可运行 `node bench/github.mjs` 复核。其余题的成本变化包括模型选工具和在线检索波动，不能归功于该修复。

修复版比 Lite 和 Web Access 分别少用 50.9%、63.8%。对 Lite 的净节省中 76% 来自 itertools 长文题；去掉该题后，三组其余 8 次分别使用 21,331、27,734、45,484 tokens。中文 MDN 反而比 Lite 多用约 26%。本轮不能推断速度优势，修复版与两对照组不是同一时间运行。

## 复现

从主仓库根目录开始。以下脚本在 `tests/packages/pi-search` 运行，使用 `packages/pi-search` 的扩展代码。对照为解包的 pi-web-search-lite 0.16.0 和已安装的 pi-web-access 0.49.0：

```sh
npm ci --prefix packages
cd tests/packages/pi-search
dir=$(mktemp -d)
(cd "$dir" && npm pack pi-web-search-lite@0.16.0 --ignore-scripts --silent | xargs tar xf)
node agent-bench.mjs "$dir/package" ~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js 2 > runs.jsonl
node bench/summary.mjs runs.jsonl
```

- Pi 1.11.0，默认 `openai-codex/gpt-6-luna`，low。用 BENCH_MODEL 切换，ARM、TASK 可单独指定对照组和任务。每题每轮三组并发。超时 60s；提示最多调用 5 次，另设第 7 个模型回合仍在请求工具时终止。
- 使用 Keenable 匿名搜索。Lite 未支持匿名调用，在临时副本中只改 Keenable 端点及请求头，保留原工具、检索参数和正文格式。其他两组直接使用原生匿名接口。各组只开启 HTTP 正文读取和 GitHub 专用处理，未开启远端提取或搜索回退。Web Access 保留默认工具激活策略。网络结果与模型行为可能变化。
- 任务和初筛规则见 [agent-bench.mjs](../agent-bench.mjs)。必须调用联网工具、满足事实和出处检查；需再核对答案语义和链接，不能只看正则。归档包含回答和工具摘要，不含完整对话或认证。
- 成本为所有模型回合的 Pi usage.totalTokens 之和（含缓存命中、输入、输出和工具定义，不重复加 cacheRead），除以成功次数。失败与重试不从分子中扣除；不同于 API 账单或只比较工具输出。分题数值为每次尝试平均值。
- 匿名搜索与阅读的五个样本不足以推断所有任务。特别是长文题的目标在文档前部，不代表定位尾部内容的能力。没有评估付费 API 或长期会话。
