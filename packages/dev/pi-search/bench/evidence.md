# 第三轮：首次检索证据与外部请求

只测需要先搜索的任务，不用已知 URL 的长文题放大节省比例。沿用前两轮的 repo、versions、lookup、rust，另加入 util.parseArgs 稳定版和 Python zip(strict=True) 两题。每题重复两轮；同题四个全新 Pi 会话并发。相同模型 openai-codex/gpt-6-luna、low、60 秒上限。Keenable 匿名接口，Lite 0.16.0 的临时副本仍只改请求地址和认证头，Web Access 0.49.0 保留默认激活方式。配置及提示见 [agent-bench.mjs](../agent-bench.mjs)。

- previous：09eaeb1 + 英文菜单（79217f4）。ours：2c8e111。另行修复的压缩 HTML 表格分隔符不计入本次实测。
- tokens：各回合 usage.totalTokens 之和，含缓存命中、工具定义、失败与重试。模型回合与工具调用分别统计，一次调用可能并发多个查询。
- requests：[network.mjs](network.mjs) 统计 Pi 子进程中 Undici 和 Node HTTP 客户端产生的非 OpenAI / ChatGPT 请求，含重定向或重试。不记录 URL、密钥或请求体。不涵盖服务商内部、gh 等独立进程或其他网络实现，不能当作计费账单。
- [逐次记录](evidence.jsonl) 保留初筛 pass，另有 review 字段时按人工复核计分。第一轮 previous 的 Rust 答案引用 [官方 GitHub Release](https://github.com/rust-lang/rust/releases/tag/1.65.0)，而非预期的博客。已核对发布时间和 Stabilize let else 条目，答案与来源成立。
- 各次使用实时结果，模型可自行改写、合并、拆分查询。测试样本有限，比较的是这批任务而非所有网页或服务商。

## 成绩

| 组别 | 成功 | 总 token | 每成功一次 | 模型回合 | 工具调用 | 外部请求 |
|---|---:|---:|---:|---:|---:|---:|
| pi-search | 12/12 | 32992 | 2749 | 28 | 19 | 24 |
| previous | 12/12 | 41111 | 3426 | 34 | 23 | 23 |
| Lite | 12/12 | 47021 | 3918 | 26 | 17 | 17 |
| Web Access | 12/12 | 82469 | 6872 | 37 | 27 | 54 |

本次相对旧版少 19.7% token、少 6 个模型回合，但多 1 次请求。相对 Lite 省 29.8% token，但多 2 个回合、7 次请求。仅双版本题第二轮就用了 5 次请求。多查询的请求成本仍是待优化项。每题仅两次；正文选择并非唯一变量，查询词、实时结果和代理行为都会影响成本。

## 复现

按 [README](README.md) 准备两个对照扩展，另将 79217f4 检出到独立目录并安装依赖。从 pi-search 包根目录运行：

```sh
SUITE=evidence BASELINE=/path/to/previous/index.ts node agent-bench.mjs "$dir/package" ~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js 2 6 > runs.jsonl
node bench/summary.mjs runs.jsonl
```
