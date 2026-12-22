# 中文政策、云服务定价与跨来源核验

6 题各两轮，一题一次新 Pi 会话。先看过与节假日、定价、补贴相关的摘要；另三题是统计公报、NASA/ESA 发射记录、uv/pip 许可。第二次实验复用相同题目，不作为新盲测。模型 openai-codex/gpt-6-luna、low、60 秒限制；使用订阅，搜索只允许匿名 Keenable。按 [reading](reading.md) 的方式让 Lite 0.16.0 走同一个匿名搜索端点，保留其 HTML → Jina 默认正文读取。Access 0.49.0 允许 HTTP → Jina。网络计量及其限制见 [evidence](evidence.md)，请求数不代表收费次数。ms 含进程启动、网络、模型和工具，非纯本地耗时。实验 A 尾部与 B 开头短暂重叠，延时仅供参考。

- [A](research-a.jsonl)：候选 2bd3286，按词提取中文句子、缩短汉字密集结果、优先保留带数字的表格行与表头。
- [B](research-b.jsonl)：候选 acf633f，改用相邻汉字对，保留短段中的日期和限定条件。只复测与旧版及 Lite 的差距。
- previous 为 8bd5b56。数据中的 ours 表示候选，**不是交付版本**。两版均撤回。恢复原排序后另加读取失败提示，未计入下表。

|实验|组|成功|总 token|每成功 token|模型回合|请求|平均秒/次尝试|
|---|---|---:|---:|---:|---:|---:|---:|
|A|previous|12/12|57587|4799|36|28|11.09|
|A|候选|10/12|45038|4504|31|24|9.08|
|A|Lite|9/12|54640|6071|26|21|8.25|
|A|Access|9/12|112355|12484|40|160|21.59|
|B|previous|12/12|48811|4068|32|24|12.11|
|B|候选|9/12|52539|5838|36|27|9.97|
|B|Lite|10/12|64989|6499|30|30|9.07|

## 判分与取舍

保留 pass 正则初筛和人工复核 review，失败与超时仍计成本。按对应官方出处复核争议项：接受含空格的中文日期、中国政府网转载的国家统计局公报（content_7008605.htm）和 pip 官方 PyPI 发行记录（license_expression=MIT）。没有自动修正回答中的坏链接：统计公报使用 stats.gov.cn 裸域的 URL 在本机 ENOTFOUND，www.stats.gov.cn 对应原文可返回 200 及公报标题；ESA 的 /layout/set/html_npl/ 两条旧链接跳转后为 404。以上失效引用即使事实正确也判失败。DNS、外站状态和模型选中的网址都有波动。对照中有一例 Access 超时。这里的成绩是本次环境下的结果，不证明某候选引起了更多死链，或旧版在更多场景必然成功。

[同摘要回放](research-replay.jsonl)使用另外十条查询，把每题同一份原始 hits 喂给旧版与候选 B，排除 URL 再查目标字串。原始数据九题包含全部预设字串，旧版输出命中七题，B 命中九题，输出总字符 10577 → 9115。它只是开发诊断，不证明事实或归属正确，不能抵消真实任务中引用失败。未用额外请求逐条探测搜索结果；当前只在用户已发起的 read_page 中报告主机解析失败和原站 404/410，不能解决模型只引用摘要的情形。

## 复现

将旧版和对应候选分别检出、安装依赖；在候选工作区使用本轮 agent-bench.mjs、bench/network.mjs 和 bench/research-replay.mjs。仅传入可信扩展。结果复核不自动套用到新运行。

```sh
SUITE=research BASELINE="$previous/index.ts" node agent-bench.mjs "$lite" "$access" 2 6 > runs.jsonl
# B 再设置 SKIP_ACCESS=1
node bench/summary.mjs runs.jsonl
node bench/research-replay.mjs "$previous"
```
