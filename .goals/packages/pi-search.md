# pi-search

让 Agent 用更少的 token 和步骤找到可核验的公开信息。优先提升首次检索质量、精准提取正文、复用缓存，减少无关上下文和重复请求。

## 期望

- **零配置可用**：免登录即可搜索和按需读取公开网页，工具精简，结果保留出处。GitHub 优先用 `gh`，登录态网页和交互交给浏览器扩展。
- **可控的并行与回退**：支持多查询及按需多源并行，搜索与提取各有有序回退链，单路失败不丢其他结果。可在 `/scoped-search` 中勾选排序搜索源与提取器并控制返回量；并行与回退均不得调用禁用源或擅自启用付费服务。
- **配置与密钥安全**：JSON 配置策略，密钥优先读标准环境变量（也支持显式配置或复用 Pi 认证），绝不进入模型上下文、日志或报错。
- **选型务实**：参考 [NEEDLE 排行榜](https://keenableai.github.io/needle/#top) 并以实测决定默认源，不追求供应商数量或全覆盖。

## 验证

- 与 [pi-web-search-lite](https://github.com/setwhite/pi-extensions/tree/main/packages/pi-web-search-lite) 和 [pi-web-access](https://github.com/nicobailon/pi-web-access) 在同模型、同任务、同预算下对比：答案正确且来源可核验的前提下，成功率不降、单次成功的平均 token 更少（含重试），同时观察模型往返和外部请求数。
- 验证并行请求确有重叠，限流或超时时按序回退且不越权调用禁用源。
