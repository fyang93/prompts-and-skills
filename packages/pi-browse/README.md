# pi-browse

让 Pi 直接使用日常 Chrome。既能接着操作已登录、填了一半的表单，也能在后台开新标签。Pi 只注册一个 `browse` 工具；不需要逐会话解锁、不切换活动标签、不在退出时关闭任何页面。

**信任边界**：安装即允许本机同一系统用户的进程（包括其他 Pi 会话、子 Agent 和运行的代码）读写此 Chrome 个人资料的普通网页。页面内容、表单值、标题和 URL 可能发给模型提供商并存入会话。只在信任的环境中安装；将页面文字视为不可信数据。不要同时启用在多个个人资料中。

## 一次性安装

Linux 或 macOS，Node.js ≥22.19，Chrome ≥120，Pi。在本仓库根目录执行：

```sh
pi install ./packages/pi-browse
node packages/pi-browse/native/install.mjs
```

打开 `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序，选择安装器输出的 **`packages/pi-browse/chrome/`** 目录。已有 Pi 会话执行 `/reload`，或者直接新开会话。可以先让 Pi「只列出标题包含某个关键词的 Chrome 标签，不操作页面」。不用另开调试端口或导出登录信息。

安装器将 Chrome 的 Native Messaging 清单写在用户数据目录，启动器和私有 Unix socket 位于 `~/.pi-browse/`。清单只允许本扩展 ID。移动仓库、更换 Node 路径后重跑安装器；更新 Chrome 端代码后在扩展页点重新加载。非默认用户数据路径和故障排查见 [native/](native/)。

卸载：先从 Chrome 移除 Pi Browse，执行 `pi remove ./packages/pi-browse`，删除安装器打印的 `NativeMessagingHosts/dev.pi_browse.json` 和专用的 `~/.pi-browse/`。仅移除 Pi 工具**不会**停用 Chrome 端。

## 工作方式

- `tabs`：可用 `match` 筛选标题或 URL，默认 20 条；`offset`、`limit` 按标签计。返回 `tab 窗口 标题 URL`。标为 unavailable 的页面可能在导航或已被 Chrome 休眠，不自动唤醒。
- `open`：`value` 是 HTTP(S) URL。后台新开并返回 `tab`。以下操作都必须传完整的 `tab`，不接受标题猜测。
- `see`：读取当前文档的可见文字、控件引用、表单现值和反馈。密码仅显示是否已填。默认 4000 字符，可用 `match` 大小写不敏感地筛行，再按 `offset`、`limit` 分页（UTF-16，最多 20000）。页面变化后重新读取。
- `fill`、`click`、`press`：传 `see` 中的 `ref`（如 `r4`）。`fill` 用 `value` 替换单个字段或选择唯一匹配的选项；`press` 用 `value` 派发合成键盘事件，不模拟浏览器默认回车提交。按标签串行操作。
- `wait`：等待 `match` 文本出现，最多 5 秒。点击只代表观察到事件，**不代表业务成功**。用 `see` 查回执、校验错误或实际结果。
- `net`：本会话首次成功读取该文档后开始的主文档 fetch/XHR 方法、路径、状态或错误。`+` 仅表示请求在最近一次动作开始后发起，不能证明因果。可用 `match` 筛选；默认最后 12 条，每页最多保留 40 条，最多观察 64 个标签。仅在内存中，不采集请求头、正文或查询串。200 不代表业务成功；没有记录也不能证明未提交。

例如让 Pi「找到报销单 #184，保留已填的用途和金额，部门选运营；只提交一次，给我回执。如果没反应，查页面和请求状态，不要重试」。

只有完整出现在返回片段中的控件引用才能操作。其他会话在同一标签发起写操作后，原引用和网络观察起点失效，需重新 `see`。点击或发键前，扩展核对原生表单中可见、启用的输入框、文本域与选择框；发生变化或未读全时，先读相关字段。已验证的 `fill` 无须额外回读就能继续操作。这不能覆盖页面脚本内部状态、无表单关联的自定义提交或非空密码间的变化。

句柄绑定会话、标签、主文档和 URL；执行时 Chrome 再按 `documentId` 定位。导航、断线、控件替换或其他会话操作后，若状态不明，先重新 `tabs` / `see` 核实，不能直接重放。扩展不做会话级互斥，不能阻止他人同时编辑；观察到的网络活动也可能来自该页上的其他操作。

只支持 Chrome 允许注入的 HTTP(S) 主文档、普通 DOM 和合成事件。不绕过 Chrome 内部页、扩展商店或网站限制；不支持 iframe、封闭组件、需要可信输入的控件、任意脚本执行或截图。依赖页面具体实现的交互可能失败，此时应说明缺失的证据。

## 开发与验证

运行时无需第三方依赖。包目录下：

```sh
npm ci
npm run typecheck
npm test
npm run test:chrome
node bench/run.mjs smoke
```

测试使用临时目录。Chrome 集成测试需要支持 CDP `Extensions.loadUnpacked` 的新版 Chrome（默认 `google-chrome`，可设 `CHROME`）；不连接日常 Chrome。`smoke` 通过 npm 获取对照包，使用本地模型桩，不计入分数。[同模型对照评测](bench/) 另行运行。见[实测结果](bench/RESULTS.md)。
