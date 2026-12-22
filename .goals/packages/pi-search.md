# pi-search：用更少的 token 获取可核验的公开信息

让 Agent 用更少的 token 和步骤找到可靠答案。优先提高首次检索的证据质量，精准提取正文、复用缓存，减少无关上下文、重复请求和模型往返。

API 适配是基础能力，可借鉴下方两个对照项目的实现。以接入可用、配置简单、失败可处理为准，不以供应商数量为目标，不为逐家验证而额外消耗付费额度。

零配置、免登录即可搜索和按需读取公开网页。工具接口精简，结果保留出处。GitHub 优先用 `gh`；登录态网页和交互交给 pi-chrome。

- 支持多查询并行、按需多源并行。搜索和网页提取各有可配置的有序回退链；单路失败不丢其他结果。用户可在 `/scoped-search` 中像 `/scoped-models` 一样勾选和排序搜索源、提取器，控制返回量。并行与回退均不得调用禁用源，未经允许不跨源转发或启用付费服务。
- JSON 配置策略，密钥优先用标准环境变量，也可显式配置或复用 Pi 的兼容认证。密钥不进模型上下文、日志或报错。
- 选型参考 [NEEDLE 排行榜](https://keenableai.github.io/needle/#top)，以实测决定默认源，不追求全覆盖。优先比较 Keenable、Exa、Perplexity Fast、Parallel（MCP/API）、Brave LLM Context、DeepSeek 中文检索；保留 DuckDuckGo 备选和 OpenAI/Codex 订阅选项。网页提取单独评测本地正文提取、Jina Reader 和 Keenable Fetch。

## 验收

与 [pi-web-search-lite](https://github.com/setwhite/pi-extensions/tree/main/packages/pi-web-search-lite) 和 [pi-web-access](https://github.com/nicobailon/pi-web-access) 在同模型、同任务、同预算、可比搜索源下重复对照。以答案正确且来源可核验为成功，目标是成功率不降、每次成功的平均 token 更少（全部尝试的工具定义与输入输出总量 ÷ 成功次数，含失败和重试）。同时比较每次成功的模型往返和外部请求次数。另验证并行请求确有重叠、限流或超时时按序回退且不越过授权范围。
