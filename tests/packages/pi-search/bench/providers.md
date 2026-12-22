# 免密钥搜索源的默认顺序

选 Exa MCP → Parallel MCP → Keenable。默认单源只在请求失败或没有可用链接时回退，不会因摘要不够好就自动加查。用户保存的 search 顺序（包括空数组）优先。此比较只覆盖三个匿名端点，不代表付费 API 或整场 Agent 任务。

## 方法

28 道固定公开题（中英各半），每题三次，每次同题并发查三家，10 秒上限，关闭本地缓存和跨源回退，保留失败。不使用登录或 API key。单次按默认 limit=3、maxChars=6000 渲染。Parallel 可能返回更多条，三家只评实际呈现的前三条。ms 从调用 lookup 到适配器返回，含网络，不含摘要渲染、页面读取、模型和回退。重复题可能命中供应商缓存，不能作为独立样本估算长期可用率。

- [trial](providers-trial.jsonl)：16 题×2，698e1ba；[holdout](providers-holdout.jsonl)：另 12 题×2，加入 API 签名优先后。两组共 168 次调用。
- [final](providers-final.jsonl)：701b42a，加入行内代码类名匹配后，同 28 题再跑一次，84 次调用。不是独立盲测。
- rawRank / rank：预定来源域名或路径上，同一结果的标题及原始摘要 / 实际展示摘要含全部标记的最早排名（0 为不命中）。匹配只看字串，不能验证数字归属、语义正确性或其他来源是否也有效。保留原判；MDN 的 “count back from the last item” 与从末尾倒数等价，三次按 review.rank 复核为首条命中。
- 前两轮对每条首次命中 URL 去重后用 read_page 仅 HTTP 直连一次（8 秒，60 个不同 URL）。可返回内容的链接：Keenable 18/23，Exa 19/24，Parallel 21/25。超时或读取失败不等同于失效；不同组有重叠，未核验每条正文论断。无运行时链接探测。

## 结果

|源|返回结果|原摘要命中|展示命中（复核后）|首条命中|P50 / P90 ms|
|---|---:|---:|---:|---:|---:|
|Exa MCP|80/84|79|69|65|279 / 331|
|Parallel MCP|84/84|75|72|63|576 / 875|
|Keenable|84/84|75|69|63|420 / 583|

只看最后 28 次，各家原始命中均 25，展示分别 23、24、23。Exa 的优势在响应时间，非单源稳定性。Exa 未命中（含失败）的 15 次中，Parallel 独立查前三条可补 13 次，Keenable 可补 8 次。这是互补性上限，不是并行合并后必然能看到的结果。

按同题同轮结果**模拟** Auto 单源顺序：Exa 有 4 次失败，才追加 Parallel，其中 3 次命中。新顺序展示命中 72/84，88 次请求，串行时间相加的 P50 / P90 为 279 / 428 ms。旧顺序 Keenable 全部有结果、不回退，命中 69/84，84 次请求，420 / 583 ms。Parallel 首位则 72/84、84 次请求、576 / 875 ms。使用最近秩百分位。这是配对估算，不是实测串行耗时或端到端提速。若更在意少请求，可手动把 Parallel 提到第一。

## 重跑

```sh
node bench/providers.mjs > trial.jsonl
HOLDOUT=1 node bench/providers.mjs > holdout.jsonl
FINAL=1 node bench/providers.mjs > final.jsonl
node bench/providers.mjs final.jsonl
```

脚本默认不保存正文；DETAILS=1 可本地复核片段。归档只保留指标、命中域名、直连结果与复核说明；复核及直连不自动执行。当前代码重跑均使用当前摘要算法。
