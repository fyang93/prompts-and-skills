# pi-buff 资源目录

[安装与更新](README.zh.md) · [English](CATALOG.md) · [全家福](assets/pi-buff-family.png)

<p align="center">
  <img src="assets/workflow.zh.svg" alt="pi-buff 典型开发工作流：设定 GOAL.md、方案讨论与分工、/goal 推进实现、验证与回归、Claude 与 agy 交叉审核后推送。" width="100%">
</p>

用 [bitter-lesson](skills/bitter-lesson/SKILL.md) 定好 `GOAL.md`，通过 [agent-delegation](skills/agent-delegation/README.zh.md) 拉 Claude / agy 协同，再用 `/goal` 推进：

> `/goal` 按 `GOAL.md` 推进改动。先和 Claude 确认方案，改完用测试对比证明收益，最后交给 Claude 和 agy 交叉审核通过再 push。

一次安装上面这套工作流常用组合（Pi 1.10+、Chrome 120+、Python 3.8+）：

```sh
npx pibuff --skill bitter-lesson agent-delegation --package pi-goal pi-wake pi-compact pi-browse
```

选范围、确认，运行 `/reload`（或重启 Pi），再运行 `/setup-browse`。*（如需在 `GOAL.md` 里挂验收门禁，可加 `--prompt audit-agent-context reduce-architecture-entropy`。）*

## 扩展（9）

除了使用 `pibuff`（Git），你也可以直接从 npm 安装扩展，包名为 `npm:pi-buff-<后缀>`，例如 `pi install npm:pi-buff-peer`（仅限扩展，不含技能；每个扩展仅选一种来源，切换前请先在原安装范围移除旧来源）。

| | 扩展 | 用途 |
| --- | --- | --- |
| <img src="assets/pi-browse.png" width="36" height="36" alt=""> | [pi-browse](https://github.com/norepfy/pi-browse) | `/setup-browse` 连接已登录 Chrome（[信任边界](https://github.com/norepfy/pi-browse#readme)） |
| <img src="assets/pi-codex.png" width="36" height="36" alt=""> | [pi-codex](https://github.com/norepfy/pi-codex) | 查看 Codex 额度和重置时间 |
| <img src="assets/pi-compact.png" width="36" height="36" alt=""> | [pi-compact](https://github.com/norepfy/pi-compact) | 本地检查点与回查（零模型调用） |
| <img src="assets/pi-footer.png" width="36" height="36" alt=""> | [pi-footer](https://github.com/norepfy/pi-footer) | 自适应宽度终端底栏 |
| <img src="assets/pi-goal.png" width="36" height="36" alt=""> | [pi-goal](https://github.com/norepfy/pi-goal) | `/goal` 推进目标，Esc 停止 |
| <img src="assets/pi-lark.png" width="36" height="36" alt=""> | [pi-lark](https://github.com/norepfy/pi-lark) | 飞书 / Lark 机器人（仅限可信项目） |
| <img src="assets/pi-peer.png" width="36" height="36" alt=""> | [pi-peer](https://github.com/norepfy/pi-peer) | 按名联系本机 Pi 会话，发送方无需设名 |
| <img src="assets/pi-search.png" width="36" height="36" alt=""> | [pi-search](https://github.com/norepfy/pi-search) | 网页搜索、读网页与 PDF（`/setup-search`） |
| <img src="assets/pi-wake.png" width="36" height="36" alt=""> | [pi-wake](https://github.com/norepfy/pi-wake) | 定时与后台事件提醒（Python 3.8+） |

## 技能（5）

| | 技能 | 用途 |
| --- | --- | --- |
| <img src="assets/agent-delegation.png" width="36" height="36" alt=""> | [agent-delegation](skills/agent-delegation/README.zh.md) | 在 Herdr 或 Tern 分派任务（Bun 或 Node.js 22.19+） |
| <img src="assets/agent-link.png" width="36" height="36" alt=""> | [agent-link](skills/agent-link/README.zh.md) | 跨设备临时收件箱（Python 3 + `cloudflared`） |
| <img src="assets/bilibili-download.png" width="36" height="36" alt=""> | [bilibili-download](skills/bilibili-download/SKILL.md) | 下载可访问的 B 站视频为 MP4（Python 3） |
| <img src="assets/bitter-lesson.png" width="36" height="36" alt=""> | [bitter-lesson](skills/bitter-lesson/SKILL.md) | 围绕项目目标验证假设 |
| <img src="assets/transcribe.png" width="36" height="36" alt=""> | [transcribe](skills/transcribe/SKILL.md) | 豆包云端转写（Python 3 + FFmpeg；上传音频） |

单独安装技能：`bunx skills add norepfy/pi-buff --skill transcribe`（或 `npx skills ...`）。

## 提示词

[`prompts/`](prompts/) 下的斜杠命令：`setup-flake.md`（Nix flake + direnv）、`tune-pi-context.md`（上下文与 codemode）、[`khazix/reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md) 与 [`poteto/`](prompts/poteto/)（`audit-agent-context.md`、`reframe.md`、`sharpen.md`）。
