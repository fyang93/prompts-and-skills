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

每个扩展都是独立的 Git 仓库，可以按需安装，无需克隆 pi-kit。旧版用户请先用 `pi list` 确认来源，再用 `pi remove <旧来源>` 移除同名扩展（项目级安装加 `--local`）。

```sh
pi install git:github.com/norepfy/pi-codex-plan
pi install git:github.com/norepfy/pi-flex-footer
pi install git:github.com/norepfy/pi-wake
pi install --local git:github.com/norepfy/pi-lark-bot
```

[pi-wake](https://github.com/norepfy/pi-wake) 需要 Python 3.8+。[飞书机器人](https://github.com/norepfy/pi-lark-bot) 仅在信任的项目里安装。[pi-browse](https://github.com/norepfy/pi-browse) 会让本机同一用户的进程读写已登录网页，请先阅读安装步骤和信任边界。

## 本地开发

`packages/` 下的扩展是 Git 子模块，主仓库固定每个扩展的提交。

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-kit.git
cd pi-kit
```

已有仓库在拉取后执行 `git submodule update --init --recursive`。在 Pi 中信任本项目后，[项目配置](.pi/settings.json) 会加载本地的 pi-flex-footer、pi-wake、技能和提示词。修改扩展时，先在子仓库的分支提交并推送，再在主仓库提交对应的子模块指针。

在仓库根目录按需运行检查：

```sh
python3 -m unittest discover -s tests  # 技能、pi-flex-footer 和 pi-wake
(cd packages/pi-browse && npm ci && npm run typecheck && npm test)
npm --prefix packages/pi-codex-plan test
(cd packages/pi-lark-bot && npm ci && npm run typecheck && npm test)
```
