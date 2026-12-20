# agent-kit

[English](README.md)

## 安装技能

```sh
bunx skills add fyang93/agent-kit --skill transcribe
# 没有 Bun 时：
npx skills add fyang93/agent-kit --skill transcribe
```

## 目录

```text
agent-kit/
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
    ├── pi-flex-footer/             # 底栏随终端宽度显示模型和用量（Pi TUI）
    ├── pi-lark-bot/                # 飞书 / Lark 机器人（独立安装，herdr + Node.js 22+）
    └── pi-wake/                    # 向 Pi 会话发送提醒和后台事件（Python 3）
```

## 安装 Pi 扩展

```sh
pi install git:github.com/fyang93/agent-kit
pi config
```

默认启用底栏、pi-wake 扩展和 pi-wake 技能。[pi-lark-bot](packages/pi-lark-bot/) 需在信任的项目里单独安装。用 `pi config` 按需开关，运行 `/reload` 生效。
