# agent-kit

[English](README.md) · 简体中文

独立的 Agent Skills、Pi 提示词模板和 Pi 扩展包，按需安装。

## 安装 Skills

优先使用 `bunx skills` 查看列表，再按名称安装：

```sh
bunx skills add fyang93/agent-kit --list
bunx skills add fyang93/agent-kit --skill transcribe
```

没有 Bun 时，改用 `npx skills`：

```sh
npx skills add fyang93/agent-kit --skill transcribe
```

将 `transcribe` 换成下表中的技能目录名。默认安装到当前项目，加 `-g` 安装到当前用户。此命令不会安装 Pi 扩展包。

## skills/

| 路径 | 功能 | 依赖 |
| --- | --- | --- |
| [`skills/agent-link/`](skills/agent-link/) | 通过临时链接在智能体之间传递消息和文件。 | 发起端需要 Python 3 和 `cloudflared`；在 Pi 中发起还需在同一范围安装 [pi-wake](packages/pi-wake/)。接收端只需 HTTP。 |
| [`skills/bilibili-download/`](skills/bilibili-download/) | 并行下载有权访问的哔哩哔哩视频，保存为 MP4。 | Python 3 |
| [`skills/bitter-lesson/`](skills/bitter-lesson/) | 围绕项目目标检验假设、验证结果。 | 无 |
| [`skills/herdr-delegation/`](skills/herdr-delegation/) | 在 Herdr 窗格中分派任务并核对回复。 | Herdr 及智能体集成（默认 Pi）；Bun 或 Node.js 22.19+。 |
| [`skills/transcribe/`](skills/transcribe/) | 从本地音视频提取音频，发送到豆包输入法云端转写。 | Python 3、FFmpeg、网络连接 |

## prompts/

信任本项目后，Pi 会通过 [`.pi/settings.json`](.pi/settings.json) 加载模板。用文件名调用，例如 `/sharpen <任务>`。模板均不依赖本仓库的技能或扩展包。

| 路径 | 功能 | 依赖 |
| --- | --- | --- |
| [`prompts/setup-flake.md`](prompts/setup-flake.md) | 生成或更新 `flake.nix` 和 `.envrc`，配置开发环境。 | Nix flakes, direnv, nix-direnv |
| [`prompts/tune-pi-context.md`](prompts/tune-pi-context.md) | 根据模型计费阈值和 MRCR v2 评分调整 Pi 全局上下文上限和 codemode 配置。 | Pi |
| [`prompts/khazix/reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md) | 分步重构，简化架构并验证每一步。 | 项目验证工具 |
| [`prompts/poteto/audit-agent-context.md`](prompts/poteto/audit-agent-context.md) | 将可执行的规则转为代码或测试，评估剩余文档的作用。 | 项目验证工具和评测环境 |
| [`prompts/poteto/reframe.md`](prompts/poteto/reframe.md) | 解释领域术语，并用这些术语改写需求描述。 | 无 |
| [`prompts/poteto/sharpen.md`](prompts/poteto/sharpen.md) | 在不扩大范围的前提下细化任务、改写提示词。 | 无 |

## packages/

| 路径 | 功能 | 依赖 |
| --- | --- | --- |
| [`packages/pi-flex-footer/`](packages/pi-flex-footer/) | 在 Pi 底栏显示当前模型和用量，按终端宽度自动换行。 | Pi, Pi TUI |
| [`packages/pi-wake/`](packages/pi-wake/) | 将提醒和后台事件发送到发起任务的 Pi 会话。内含 [pi-wake 技能](packages/pi-wake/skills/pi-wake/) 和 CLI。 | Pi, Python 3 |

在本仓库根目录按需执行对应命令：

```sh
pi install "$PWD/packages/pi-flex-footer"
pi install "$PWD/packages/pi-wake"
```

仅安装到某个项目时，在目标项目中运行 `pi install --local /绝对路径/agent-kit/packages/<包名>`。Pi 直接从本地目录加载扩展，请保留仓库目录并在 Pi 中执行 `/reload`。
