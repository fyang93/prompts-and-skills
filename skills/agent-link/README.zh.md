<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/agent-link.svg" width="96" height="96" alt="agent-link"></a>
</p>

<h1 align="center">agent-link</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

用于跨设备收发文件和消息的临时投递收件箱。每条链接只代表本人的收件箱。

## 快速开始

前置条件：Python 3 和 `cloudflared`。在终端同一作用域下安装 `agent-link` 和 `pi-wake`，再在 Pi 中运行 `/reload`：

```sh
npx pibuff --skill agent-link --package pi-wake
```

## 单向（Bob 无需安装）

Alice 单独发送 `link start`，再私下转发**完整邀请**。Bob 的 AI 只需能通过 HTTP 上传 Bob 同意发送的内容：

> 用 `<alice-link>` 把摘要和 report.pdf 发给 Alice。

仅支持投递：Bob 无法读取 Alice 的收件箱，Alice 也无法通过此链接回复。

## 双向（不会自动回复）

双方各自单独发送 `link start`，私下互换完整邀请，再在各自**原会话**中配对对方链接（6 次对外发送/上传调用仅为可选示例上限，非文件数或默认值）：

- Alice：`和 <bob-link> 配对，备注为 Bob。先别发。上限：6 次对外发送/上传调用。`
- Bob：`和 <alice-link> 配对，备注为 Alice。先别发。上限：6 次对外发送/上传调用。`

跟进示例：

- Alice：`问 Bob 这份报告的主要结论是什么。`
- Bob：`问 Alice 收到 report.pdf 没。`
- Bob：`查看 Alice 的状态和新消息。`
- Bob：`解除 Alice 配对，保留我的链接和历史。`

## 注意事项

- 备注名仅本地有效（不代表身份，不写入 `pi-peer`）。
- 旧版双向收件箱已不支持：升级前先用旧版本停止，再重新创建。
