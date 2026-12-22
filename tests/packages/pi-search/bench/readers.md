# Reader 小样本

运行 `node bench/readers.mjs`。每页同时单独调用四个读取器各一次；只使用公开 URL 与免密钥服务。下表为首屏 6000 字符内能否找到预定文本及耗时（毫秒），不是完整页面正确率，也不是重复测速。

| 页面 | HTTP | Exa MCP | Jina | Keenable |
|---|---:|---:|---:|---:|
| example.com | ✓278 | ✓540 | ✓690 | ✓556 |
| Quotes JS | ×651 | ✓297 | ✓1133 | ✓3551 |
| Quotes JS delayed | ×645 | ×222 | ×3080 | ×11858 |
| Scrape This Site AJAX 标题 | ✓686 | ✓334 | ✓1215 | ✓1721 |
| Python functions#zip | ✓508 | ×720 | ×3442 | ×510 |
| MDN TimeoutError | ✓324 | ✓172 | ✓712 | ✓394 |

HTTP 失败两页，三个远端都只能补回其中一页。AJAX 页只查标题，不能证明能获取点击后的数据。Python 是锚点定位优势，远端只发去掉片段的 URL，未命中不等于整页没有该内容。Exa MCP 值得作为可选快速回退；不推断付费 Exa Contents 或 Firecrawl 的表现。实测默认链在普通 Quotes JS 页由 HTTP 识别空壳并回退 Jina 取到目标引文。
