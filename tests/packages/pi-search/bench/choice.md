# 按次控制 read_page 读取量

[事前协议](choice-protocol.md) · [24 个独立会话](choice.jsonl)。产品 c0346a7 对 e5ebfc9 和 Lite 0.16.0。4 个给定 URL 老题各跑 2 轮，Pi RPC，openai-codex/gpt-6-luna low，90 秒、8 回合（追问共用）。同源匿名 Keenable，HTTP 和 Jina；使用 [duel](duel.md) 的相同适配、权限和严格评分。未改提示引导 limit，未使用个人搜索配置。不是开放搜索或独立新题验收。

|版本|成功|总 Token|回合|外部请求|平均 / 中位秒|
|---|---:|---:|---:|---:|---:|
|按次读取|8/8|55350|22|9|15.13 / 10.17|
|旧版|8/8|64596|25|16|9.00 / 6.66|
|Lite|6/8|362533|24|14|9.75 / 5.70|

- 新版 11 次 read_page 都选了 match，10 次指定 limit，范围 2,000–20,000，7 次超过 6,000。它是上限而非目标长度。两次招行追问各只下载一次。模型选择了参数不等于证明默认全文更好。
- 新版 RFC 9110 首轮总耗时 61.36 秒，工具执行区间并集 0.51 秒。旧版同场用 9 次请求。保留这两次异常，不能推断整体提速。其他组同样有波动。
- 所有指定页面均有读取记录。保留 pass，review 优先：Lite 两次招行资本充足率均答第 13 页，实际第 12 页；RFC 9110 第一轮 “can be heuristically cached” 与肯定回答等价，复核计成功。复核链接与原文参见 [focus](focus.md) 和 [comparison](comparison.md)。
- 另用隔离的真实 Pi 直接调用工具（不经模型）：RFC 3339 默认全文含 §4.2 和附录末行。换成 12,000 字符分页，再以 16,000 字符续读，下一偏移 28,000；模拟剩余上下文 292 token 时正文截在 292。RFC 9110 首批返回偏移 51,200。两个 URL 共 2 次下载。极小字节窗口落在长数字内部时停滞的问题在横评后由 091978f 补测并修复。

复现：按 duel 的隔离方式准备基线和 Lite，分别以 TASK=timestamps、uri 运行 SUITE=focus，以 TASK=vite、bank 运行 SUITE=duel，均设 READ_CHOICES=1 SKIP_ACCESS=1 BASELINE="$baseline/index.ts"，不设 SHARD，执行 `node agent-bench.mjs "$lite" /dev/null 2 14`。新记录需单独复核。离线统计：`node bench/acceptance-summary.mjs bench/choice.jsonl`。
