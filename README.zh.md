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
│   ├── khazix/                     # aka 数字生命卡兹克
│   │   └── reduce-architecture-entropy.md  # 分步重构并验证架构
│   └── poteto/                     # aka Lauren Tan
│       ├── audit-agent-context.md  # 将智能体指令转为自动检查
│       ├── reframe.md              # 用领域术语重写需求
│       └── sharpen.md              # 细化任务，不扩大范围
└── packages/                       # Pi 扩展包
    ├── pi-browse/                  # 直接操作已登录的 Chrome 标签页（需一次性安装 Chrome 扩展）
    ├── pi-codex-plan/              # 显示 Codex 额度、重置卡和重置预告
    ├── pi-flex-footer/             # 底栏随终端宽度显示模型和用量（Pi TUI）
    ├── pi-lark-bot/                # 飞书 / Lark 机器人（独立安装，herdr + Node.js 22+）
    └── pi-wake/                    # 向 Pi 会话发送提醒和后台事件（Python 3）
```

## 安装 Pi 扩展

每个扩展都是独立的 npm 包，按需选择下面的命令。飞书机器人仅在信任的项目里安装：

```sh
pi install npm:pi-codex-plan
pi install npm:pi-flex-footer
pi install npm:@norepfy/pi-wake
pi install --local npm:pi-lark-bot
```

`pi-browse` 从本仓库安装，允许本机同一用户的进程读写已登录网页。请先阅读 [安装步骤和信任边界](packages/pi-browse/)。

`pi-wake` 自带技能和命令行脚本，需要 Python 3.8+。参见 [飞书机器人配置](packages/pi-lark-bot/)。

## 本地开发

在 `packages/` 下对应的子目录里管理依赖，无需在仓库根目录运行 `npm install`。在 Pi 中信任本项目后，[项目配置](.pi/settings.json) 会加载本地的 `pi-flex-footer` 和 `pi-wake`，替代全局安装的同名 npm 包，同时加载仓库里的技能和提示词。

在仓库根目录按需运行检查：

```sh
python3 -m unittest discover -s tests  # 技能、pi-flex-footer 和 pi-wake
(cd packages/pi-browse && npm ci && npm run typecheck && npm test)
npm --prefix packages/pi-codex-plan test
(cd packages/pi-lark-bot && npm ci && npm run typecheck && npm test)
```
