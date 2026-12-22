# pi-kit

[English](README.md)

> [!IMPORTANT]
> **不要用 `pi install` 安装 `pi-kit`。** 这里是 [Pi](https://pi.dev/) 扩展、技能和提示词的索引，不是一个 Pi 包。按需安装下面的单个扩展或[技能](#安装技能)，无需克隆本仓库。

这些资源仅在 Pi 中验证过，其他 Agent Harness 可能需要适配。

## 安装 Pi 扩展

| 扩展 | 用途 | 安装命令 |
| --- | --- | --- |
| [pi-codex-plan](https://github.com/norepfy/pi-codex-plan) | 查看 Codex 额度和重置时间 | `pi install git:github.com/norepfy/pi-codex-plan` |
| [pi-flex-footer](https://github.com/norepfy/pi-flex-footer) | 自适应终端宽度的底栏 | `pi install git:github.com/norepfy/pi-flex-footer` |
| [pi-wake](https://github.com/norepfy/pi-wake) | 定时提醒和后台事件（Python 3.8+） | `pi install git:github.com/norepfy/pi-wake` |
| [pi-lark-bot](https://github.com/norepfy/pi-lark-bot) | 飞书 / Lark 机器人，仅在信任的项目里安装 | `pi install --local git:github.com/norepfy/pi-lark-bot` |
| [pi-browse](https://github.com/norepfy/pi-browse) | 操作已登录的 Chrome，先读[信任边界](https://github.com/norepfy/pi-browse#readme) | `pi install git:github.com/norepfy/pi-browse` |

如果已安装旧版，用 `pi list` 查看来源，再用 `pi remove <旧来源>` 移除同名扩展（项目级安装加 `--local`）。

## 安装技能

以 `transcribe` 为例，`--skill` 指定要安装的单个技能：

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
│   ├── agent-delegation/           # 在 Herdr 或 Tern 中分派任务（Bun 或 Node.js 22.19+）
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
    ├── dev/                        # 扩展测试、评测和实验数据（主仓库）
    ├── pi-browse/                  # 直接操作已登录的 Chrome 标签页（需一次性安装 Chrome 扩展）
    ├── pi-codex-plan/              # 显示 Codex 额度、重置卡和重置预告
    ├── pi-flex-footer/             # 底栏随终端宽度显示模型和用量（Pi TUI）
    ├── pi-lark-bot/                # 飞书 / Lark 机器人（独立安装，herdr + Node.js 22+）
    ├── pi-search/                  # 公开网页搜索、正文和 PDF 阅读
    └── pi-wake/                    # 向 Pi 会话发送提醒和后台事件（Python 3）
```

## 本地开发

`packages/pi-*/` 是扩展子模块。测试、评测脚本和实验数据保存在主仓库的 [packages/dev/](packages/dev/)，不随扩展交付。

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-kit.git
cd pi-kit
```

已有仓库在拉取后执行 `git submodule update --init --recursive`。在 Pi 中信任本项目后，[项目配置](.pi/settings.json) 会加载本地的 pi-flex-footer、pi-wake、技能和提示词。修改扩展时，先在子仓库的分支提交并推送，再在主仓库提交对应的子模块指针。

在仓库根目录按需运行检查：

```sh
python3 -m unittest discover -s tests  # 技能、pi-flex-footer 和 pi-wake
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # 可选，隔离 Chrome 集成测试
```
