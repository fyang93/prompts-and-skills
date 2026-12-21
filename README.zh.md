# pi-kit

[English](README.md)

本仓库的扩展、技能和提示词仅在 [Pi](https://pi.dev/) 中验证过，不保证在其他 Agent Harness 中可用。如果你使用其他工具，可以按需调整。

## 安装技能

```sh
bunx skills add norepfy/pi-kit --skill transcribe
# 没有 Bun 时：
npx skills add norepfy/pi-kit --skill transcribe
```

## 目录

```text
pi-kit/
├── skills/
│   ├── agent-link/                 # 收发消息和文件（发起端需 Python 3 + cloudflared，Pi 另需 pi-wake）
│   ├── bilibili-download/          # 下载 B 站视频为 MP4（Python 3）
│   ├── bitter-lesson/              # 围绕项目目标验证假设
│   ├── herdr-delegation/           # 在 Herdr 中分派任务（Bun 或 Node.js 22.19+）
│   └── transcribe/                 # 豆包云端转写音视频（Python 3 + FFmpeg）
├── prompts/                        # Pi 斜杠命令
│   ├── setup-flake.md              # 配置 Nix flake 开发环境（direnv + nix-direnv）
│   ├── tune-pi-context.md          # 调整上下文上限和 codemode
│   ├── khazix/
│   │   └── reduce-architecture-entropy.md  # 分步重构并验证架构
│   └── poteto/
│       ├── audit-agent-context.md  # 将智能体指令转为自动检查
│       ├── reframe.md              # 用领域术语重写需求
│       └── sharpen.md              # 细化任务，不扩大范围
└── packages/                       # Pi 扩展包
    ├── pi-codex-plan/              # 显示 Codex 额度、重置卡和重置预告
    ├── pi-flex-footer/             # 底栏随终端宽度显示模型和用量（Pi TUI）
    ├── pi-lark-bot/                # 飞书 / Lark 机器人（独立安装，herdr + Node.js 22+）
    └── pi-wake/                    # 向 Pi 会话发送提醒和后台事件（Python 3）
```

## 安装 Pi 扩展

按需安装。底栏和提醒可全局使用，飞书机器人仅在信任的项目里安装：

```sh
pi install npm:@norepfy/pi-codex-plan
pi install npm:@norepfy/pi-flex-footer
pi install npm:@norepfy/pi-wake
pi install --local npm:@norepfy/pi-lark-bot
```

`pi-wake` 自带技能和命令行脚本，需要 Python 3.8+。参见 [飞书机器人配置](packages/pi-lark-bot/)。若已通过 Git 安装整个仓库，请先用 `pi remove` 移除同一作用域的旧来源，避免重复加载。安装后执行 `/reload`。
