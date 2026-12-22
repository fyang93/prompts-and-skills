# 第二轮：让 Agent 少读且不漏证据

沿用[首轮方法](README.md)和五道题，不与首轮分数拼接。新增三道题：用 Python pathlib 长文档深处的 Path.walk 验证章节定位；用中文 MDN URL.canParse 验证正文提取；用 fsPromises.cp 检验两项版本信息。仍为每题两次独立会话。同一组的分母为成功次数，分子含所有尝试；模型回合和调用次数分别统计。

1. 同一时间分题运行 previous（pi-search b7ef48a）、Lite 0.16.0、Web Access 0.49.0 和第一稿 A（fe34e7f）。A 删除隐藏模板，支持锚点和短期缓存，把搜索默认结果从 5 条改成 3 条。中文 MDN timeout 的成本从 3498 降到 2185 tokens，但双查询第一次花了 10447 tokens、6 个模型回合，且模型有时会丢掉 URL 中的锚点。
2. B（2651494）批量查询保留每条 5 个候选；压缩摘要中的 Markdown 链接；无锚点时也可按唯一的定义 ID 找回 API 章节。单独完整复测，未挑选最好轮次。
3. 最终版（8c78324）修正超长链接先被截断而无法清理的问题，再独立跑完 16 次。B 与最终版的运行时间窗口有重叠，非严格时延对照。题目已用于调优，不能把结果当作未见任务的胜率。

外部服务可能随时间变化。Keenable 对三种扩展使用同一个匿名服务，Lite 仅改临时副本的请求地址和凭据头；各工具按各自策略决定返回量。没有改动用户安装或启用的服务。请求为真实在线请求，不保证各次排序和内容相同。

## 成绩

[8 题记录](round2.jsonl)（每个版本各 16 次，含 A 和 B）和[新题记录](holdout.jsonl)可分别用 `node bench/summary.mjs 文件名` 汇总。共 114 个独立会话。新题在最终实现冻结后指定，用 Rust let-else 公告、functools.lru_cache 和中文 MDN toSorted 考察搜索、深链接和中文阅读，三组分题并发两轮，未用于调优。

|版本|8 题合计 tokens|新题合计 tokens|总成功|每成功一次 tokens|模型回合|
|---|---:|---:|---:|---:|---:|
|旧版|63023|—|16/16|3939|40|
|A|53574|—|16/16|3348|41|
|B|40969|—|16/16|2561|35|
|最终版|40427|17192|22/22|2619|49|
|Lite|73186|28964|22/22|4643|46|
|Web Access|138733|52981|22/22|8714|69|

在 11 题上最终版总量比 Lite 低 43.6%，比 Web Access 低 69.9%。减去两道 Python 深链接题后相对 Lite 仍低 20.6%。新题单算则低 40.6% 和 67.6%。主要收益来自按定义定位正文，而非更少模型回合。双版本题比旧版更贵（4586 vs 3343）。每题仅两次，不能由小差值推断稳定领先。

## 复现

准备方式见首轮说明。以下为单次四组复测（在 tests/packages/pi-search 运行）：

```sh
git -C ../../../packages/pi-search worktree add --detach "$dir/previous" b7ef48a
(cd "$dir/previous" && npm ci)
BASELINE="$dir/previous/index.ts" node agent-bench.mjs "$dir/package" ~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js 2 8 > runs.jsonl
node bench/summary.mjs runs.jsonl
git -C ../../../packages/pi-search worktree remove "$dir/previous"
```

另外用 `SUITE=holdout node agent-bench.mjs "$dir/package" ~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js 2` 跑三道新题。

只验证缓存可执行 `node bench/cache.mjs`。该脚本通过 Node HTTP 请求事件计数，分别在 pathlib 和中文 MDN 页面上查三个不同关键词。两页各自从 3 次请求降至 1 次，返回文本逐项相同。此实验不计入 Agent 成绩，缓存命中本身不等于模型 token 降低。
