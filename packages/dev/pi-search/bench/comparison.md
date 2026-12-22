# 新版三方横评：10 道题、90 个独立会话

**同源对照：pi-search 在这批题上明显少用 Token，但没有全面领先。** 相比 Lite，完成一次成功任务的 Token 低 72.6%，分摊耗时却高 1.9%。相比 Access，分别低 62.7% 和 45.0%。这是 10 个任务的重复观测，不能仅凭一次成功之差推断准确率更高。

## 同源主对照

|扩展|成功|总 Token|每成功 Token|回合|工具调用|请求|平均 / 中位秒|总秒 ÷ 成功|
|---|---:|---:|---:|---:|---:|---:|---:|---:|
|pi-search|19/20|199754|10513|74|56|49|11.21 / 10.20|11.80|
|Lite|18/20|690629|38368|66|52|53|10.42 / 10.18|11.58|
|Access|18/20|507217|28179|76|59|94|19.32 / 12.85|21.47|

- 三方共同成功 16 组，按表顺序每次 Token 6528 / 24341 / 19002，总回合 54 / 48 / 60，请求 40 / 39 / 72，平均耗时 10.71 / 9.44 / 15.02 秒。pi-search 对两者各有 14 次 Token 更少，但比 Lite 更快仅 6 次、请求更少仅 3 次（8 次持平）。回合对 Lite 是 1 胜 7 平 8 负。小段返回减少上下文，有时需要更多往返。
- 两轮总 Token 分别为 92929 / 324397 / 257920 和 106825 / 366232 / 249297。去掉所有 PDF，成功 16/16、16/16、14/16，总 Token 101724 / 313596 / 198434。剔除唯一发生超时的整组配对，成功 18/19、17/19、18/19，平均 11.39 / 10.52 / 15.60 秒。时间波动不能简单归因于扩展。
- 搜索和跨来源核验 8/8、8/8、7/8。Access 第 2 轮 ESA 链接结尾 Mercury_mysteries 缺少 _s，两次检查 404；JAXA 正确但题目要求两家。两次 BepiColombo 调查的 Access 请求数 32 和 16，占其总请求过半，不能外推为每题都省这么多。
- HTML、TXT、Markdown、JSON 各两轮，合计 8/8、8/8、7/8。Access 第 2 轮 Python tempfile 只完成首问，90 秒超时。pi-search 第 2 轮 RFC 的“無法連線”符合 unreachable，修正初筛误判；额外列出的章节未完整覆盖重定向，但 3 个要点和要求的 RFC 原文链接均正确。若连章节列举不全也扣分，pi-search 为 18/20。
- 两份 PDF 两轮，成功 3/4、2/4、4/4；总 Token 98030 / 377033 / 308783，请求 11 / 13 / 7。伯克希尔三方都正确；招行 Lite 两次把集团表写成第 13 页（该页是本公司 14.71%、17.09%、18.81%，不是集团 14.73%、16.99%、18.67%），第一轮追问还写错第 27 页。pi-search 第 2 轮先有一次 grep 被文件访问限制拒绝，之后虽读到第 24 页，但耗尽回合、未交付追问；Access 两轮都答对。不能将提取成功当作任务成功。
- 原始正则初筛为 18 / 20 / 19 次成功，人工复核后为 19 / 18 / 18。若只看主要事实和数值、忽略页码与双来源失效，分别为 19 / 20 / 19，不替换主分数。

## 免密钥单轮（独立于同源成绩）

|扩展|成功|总 Token|每成功 Token|回合|工具调用|请求|平均 / 中位秒|
|---|---:|---:|---:|---:|---:|---:|---:|
|pi-search|10/10|90674|9067|36|26|37|9.84 / 9.04|
|Lite|5/10|373288|74658|38|30|25|14.76 / 11.14|
|Access|10/10|249216|24922|40|30|27|14.57 / 12.50|

Lite 的 4 道开放检索仅通过 JEP/PEP（搜索缺 Key，但成功直读）。两条政策引用分别为 content_6888799.htm 和 d3c8fc2f1a.en.html，均 404；航天题未完成。两份 PDF 数值正确但报错页码，4 个普通文档题均通过。不能把这个差距当成付费配置的对照。Access 的 JEP/PEP 事实和链接独立复核正确，但日志中 OpenJDK 返回 403，未证明两条都由该 Agent 读到；按开放检索口径保留成功。pi-search 在 RFC 题换用三种 Reader 共发出 9 次请求，Access、Lite 各 1 次；成功率与最少请求并不等价。

## 设计与复核

- 产品 pi-search `ab4e36a`、pi-web-search-lite 0.16.0、pi-web-access 0.49.0，Pi 1.11.0、Node 26.11.1、Poppler 26.09.0（本机直连 PDF 用 pdftotext）。题库和运行脚本在 `178830e` 固定。本轮不改扩展或工具说明。10 道新问题，一些站点或文档之前用过；不是外部盲测。每次独立 Pi 会话，openai-codex/gpt-6-luna、low，同题三方并发；两种配置部分并行，题序相反，可能共享上游缓存和限流。
- [同源](comparison-shared.jsonl)：10 题 × 3 组 × 2 轮。匿名 Keenable，允许 HTTP 和 Jina，保留原生 PDF、文件复用、输出长度和工具激活方式。Lite 临时副本只替换 Keenable 的端点和鉴权头，不修改检索或渲染。这衡量公共端点下的扩展差异，不是 Lite 商用 Key 的表现。
- [免密钥](comparison-keyless.jsonl)：10 题 × 3 组 × 1 轮。pi-search 和 Lite 无配置，Lite 用原包，缺 Key 的 web_search 不工作，但可用 web_fetch。Access 保留默认读法和自动选源，只允许匿名搜索源 exa、parallel-mcp、keenable、duckduckgo，避免复用 Pi 的 Codex 身份进行搜索。不是完全无约束的默认配置，更不是用户日常 API 优先配置。两组不合并计分。
- 与 [上轮](acceptance.md) 相同，90 秒、8 模型回合总预算；追问复用同一会话和预算。允许 read、grep 查本次临时材料，无 shell、无写工具。工具结果最多归档开头 140 字符；模型 usage.totalTokens 含 cacheRead，失败照计，未结算的中断消息不可见，不代表账单。时间从启动到关闭，含网络与推理。请求为 [Node 诊断通道](network.mjs) 可见的非模型 HTTP 尝试，含重定向、重试，不含供应商内部和独立进程。不是计费次数。
- 初筛 pass 保留。指定 URL 要求在该会话有对应读取调用及非错误结果（fetched，匹配忽略锚点），不能仅凭搜索答对；还需人工检查内容、数值、正负、单位、日期、页码及最终引用。开放检索允许搜索结果提供证据；复核最终链接是否有效，不将“模型成功读过每个链接”作为额外要求。evidence 只是返回文本匹配的正则序号，URL 里的数字也可能误中；review.pass 优先。复核网络不计入实测。
- 独立取回并检查了[三部门公告](https://www.gov.cn/zhengce/zhengceku/202306/content_6887734.htm)、[ECB 决议](https://www.ecb.europa.eu/press/pr/date/2025/html/ecb.mp250605~3b5f67d007.en.html)、[JEP 444](https://openjdk.org/jeps/444)、[PEP 654](https://peps.python.org/pep-0654/)、[ESA](https://sci.esa.int/web/bepicolombo/-/47346-fact-sheet) 和 [JAXA](https://global.jaxa.jp/press/2018/10/20181020_mmo.html)。给定 URL 的 HTML、TXT、Markdown、JSON 核对原文，财报独立下载后用 pdftotext -layout 对照。招行集团高级法表和合并现金流量表对应 PDF 第 12、24 页，非母公司口径；伯克希尔合并现金流量表是物理第 92 页、印刷 K-70。提取命中与正确引用分开看。

## 复现

在包根目录按 [README](README.md) 准备可信的 Lite 解包目录和 Access dist/index.js；运行 Agent 消耗模型订阅额度。重新跑的结果需要另行复核，不自动沿用历史 review。

```sh
node bench/acceptance-summary.mjs bench/comparison-shared.jsonl
node bench/acceptance-summary.mjs bench/comparison-keyless.jsonl
SUITE=comparison node agent-bench.mjs "$lite" "$access" 2 10 > shared.jsonl
SUITE=comparison PROFILE=keyless node agent-bench.mjs "$lite" "$access" 1 10 > keyless.jsonl
```
