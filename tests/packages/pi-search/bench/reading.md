# 长文定位与正文证据

## 真实 Agent

[80 次原始会话](reading.jsonl)，复用 [第三轮](evidence.md) 的隔离配置、同题并发、成本口径和 60 秒限制。openai-codex/gpt-6-luna，low。八道新题各两轮。Go、SQLite、Git 和动态名言页在调试时看过；另四题（held- 前缀：Rust、中文 MDN、Go/Python 对照、TypeScript）在运行前没有根据其返回调整实现，同类站点并不完全陌生。允许模型选择搜索或读页，未强制读指定 URL，故这是有可核验引用的答题比较，不等于证明模型逐条读了原文。

- pi-search：fb33166 → c4ac602，只改变本地锚点提取；读取默认 HTTP → Jina → Keenable。
- Lite 0.16.0：保留发布版的 HTML → Jina、minChars=200、maxCharsPerPage=150000（另有宿主内联上限）。Lite 6k 仅把 maxCharsPerPage 改成 6000，和 pi-search 正文预算对齐。两组都像第三轮一样只在临时副本中把 Keenable 搜索换成匿名端点。这里不代表开发者私人使用的 Exa / Firecrawl 付费链路。
- Web Access 0.49.0：HTTP → Jina，显式允许远端回退。所有组搜索限定匿名 Keenable，无额外付费读取服务。请求为 Node 网络尝试数，非服务商内部成本。
- 保留 pass 初筛结果。人工 review 修正六个 SQLite 同义表述（没有行数上限）和两次 Web Access 词数错误。动态页要求恰好 8 词及作者；Web Access 两次给对作者但多给了词，按内容而不计词数则是 16/16，其他组 14/16。以下为严格口径，计入失败成本。

| 扩展 | 通过 | 总 token | 每成功一次 | 模型回合 | 工具调用 | 外部请求 |
|---|---:|---:|---:|---:|---:|---:|
| pi-search |14/16|41722|2980|37|21|26|
| 旧版 |14/16|59907|4279|40|24|29|
| Lite |14/16|118710|8479|36|21|24|
| Lite 6k |14/16|59945|4282|36|22|26|
| Web Access |14/16|309943|22139|59|45|51|

相对 Lite 默认、Lite 6k 分别少 64.9%、30.4% token。四道 held- 题均为 8/8，pi-search 21847、旧版 37296、Lite 79305、Lite 6k 33047、Web Access 187870 token。移除跨页对照题后，较旧版的节省从 30.4% 降为 8.1%，较 Lite 两组仍分别为 58.7% 和 35.8%。样本偏向技术文档，实时服务和模型决策有波动，不能据此断言全面领先。

## 同一 HTML 回放

[记录](anchors.jsonl)；每页只下载一次，原样交给 Lite 的 htmlToText 和新旧版 extract，相同 6000 字符窗口，不算工具包装。检查目标文字是否全部出现，不代表答案正确。10 页中，Lite 3/10（未截断为 10/10），旧版 7/10（未截断 8/10），新版 10/10。窗口字符总数分别为 56025、30243、11708。此组为提取诊断样本，不是独立盲测。Lite 的正则解析本地开销明显更低；此处未证明 DOM 更快。

## 失败与单独修复

名言页的远端文本遗漏第一条作者。9bbf64f 对空壳页面尝试本地解析有限的文章和署名记录，只取严格 JSON 中需要的字段，并标识数据来源；0a35e43 排除隐藏脚本。普通和延迟渲染样例各一次直连即可取回第一句和作者。[两次 Agent 复测](reading-fix.jsonl) 均找到了作者，各 1 次请求、2 回合；一次精确 8 词，另一次多给了两个词。严格 1/2，不替换原成绩。含这两次额外实验，pi-search 共消耗 45457 token、41 回合、28 请求，不当作等量样本比较。

## 复现

准备可信的 Lite 解包目录、Web Access 入口和安装好依赖的 fb33166 工作区。使用本轮 agent-bench.mjs；要复现修复前的实验，使用 c4ac602 的运行时代码。执行真实会话会消耗模型配额。

```sh
SUITE=reading BASELINE="$previous/index.ts" node agent-bench.mjs "$lite" "$access" 2 8 > runs.jsonl
node bench/summary.mjs runs.jsonl
node bench/anchors.mjs "$lite" "$previous"
ARM=ours TASK=dynamic SUITE=reading node agent-bench.mjs "$lite" "$access" 2 8
```
