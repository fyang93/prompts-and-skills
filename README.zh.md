# pi-buff

[English](README.md)

[Pi](https://pi.dev/) 扩展、技能和提示词索引（仅在 Pi 中验证）。

> [!IMPORTANT]
> 不要用 `pi install` 安装 `pi-buff`，它不是一个 Pi 包。请用下面的 `pibuff` 或单独安装。

## 快速开始

在目标项目目录运行 `npx pibuff` 或 `bunx pibuff`（需要 Node.js 20.12+；安装扩展还需要 Pi 和 Git）。

- 技能安装到 `.agents/skills/`（Project）或 `~/.agents/skills/`（Global）。
- 提示词和扩展使用 `.pi/` 或 `~/.pi/agent/`（可用 `PI_CODING_AGENT_DIR` 覆盖）。
- 勾选安装，取消勾选卸载。完成后重启 Pi 或运行 `/reload`。

```sh
npx pibuff --help
npx pibuff --skill transcribe agent-link --prompt sharpen
npx pibuff --skill transcribe --package pi-wake --project -y
npx pibuff --prompt '*' --global --yes
npx pibuff --all --project -y
npx pibuff@latest check
npx pibuff@latest update -y
npx pibuff@latest update --project --skill transcribe -y
npx pibuff@latest update --global -y
```

不带子命令时，资源参数只用于安装。无交互终端时，`update` 需加 `-y`；安装时还必须指定范围（`-p`/`--project` 或 `-g`/`--global`）、`-y` 和资源。从源码运行：先 `npm ci`，再执行 `node /path/to/pi-buff/cli/pibuff.mjs`。

CLI 通过 Git 从上游仓库刷新资源列表，`--help` 也会刷新。失败时会提示并回退到经过检查的缓存或内置资源，此时不会用可能过期的副本更新技能和提示词。

`check` 不改变安装状态。两个命令默认处理 Project 和 Global 两个范围内已安装的资源，也可用 `-p`/`--project`、`-g`/`--global` 或资源参数缩小范围。技能通过 `npx skills` 安装、更新与卸载（共用 `skills-lock.json` / `.skill-lock.json`）。提示词只更新与 `.pi-buff-lock.json` 记录（或旧版 `.pibuff-*.json` 收据）一致的副本。本地修改、来源不明和锁定版本的资源会跳过。

扩展通过 `pi install` / `pi remove` 安装和卸载。更新时只对 Pi 管理的干净 Git 工作树执行快进，不改配置或另一范围。Git 和依赖安装可能执行代码，请只更新信任的项目和扩展。

## 扩展

| 扩展 | 用途 | 安装命令 |
| --- | --- | --- |
| [pi-codex-plan](https://github.com/norepfy/pi-codex-plan) | 查看 Codex 额度和重置时间 | `pi install git:github.com/norepfy/pi-codex-plan` |
| [pi-flex-footer](https://github.com/norepfy/pi-flex-footer) | 自适应终端宽度的底栏 | `pi install git:github.com/norepfy/pi-flex-footer` |
| [pi-wake](https://github.com/norepfy/pi-wake) | 定时提醒和后台事件（Python 3.8+） | `pi install git:github.com/norepfy/pi-wake` |
| [pi-lark-bot](https://github.com/norepfy/pi-lark-bot) | 飞书 / Lark 机器人（仅信任的项目） | `pi install --local git:github.com/norepfy/pi-lark-bot` |
| [pi-search](https://github.com/norepfy/pi-search) | 搜索网页，读取页面及 PDF | `pi install git:github.com/norepfy/pi-search` |
| [pi-browse](https://github.com/norepfy/pi-browse) | 操作已登录的 Chrome（先读[信任边界](https://github.com/norepfy/pi-browse#readme)） | `pi install git:github.com/norepfy/pi-browse` |
| [pi-compact](https://github.com/norepfy/pi-compact) | 长会话本地检查点与按需回查（零模型调用） | `pi install git:github.com/norepfy/pi-compact` |

单独安装技能：`bunx skills add norepfy/pi-buff --skill transcribe`（或 `npx skills ...`）。

## 目录

```text
pi-buff/
├── cli/                            # pibuff 命令行工具
├── skills/
│   ├── agent-delegation/           # 在 Herdr 或 Tern 中分派任务（Bun 或 Node.js 22.19+）
│   ├── agent-link/                 # 收发消息和文件（Python 3 + cloudflared；Pi 另需 pi-wake）
│   ├── bilibili-download/          # 下载 B 站视频为 MP4（Python 3）
│   ├── bitter-lesson/              # 围绕项目目标验证假设
│   └── transcribe/                 # 豆包云端转写音视频（Python 3 + FFmpeg）
├── prompts/                        # Pi 斜杠命令
│   ├── setup-flake.md              # 配置 Nix flake 开发环境（direnv + nix-direnv）
│   ├── tune-pi-context.md          # 调整上下文上限和 codemode
│   ├── khazix/                     # aka 数字生命卡兹克
│   │   └── reduce-architecture-entropy.md
│   └── poteto/                     # aka Lauren Tan
│       ├── audit-agent-context.md
│       ├── reframe.md
│       └── sharpen.md
├── packages/                       # Pi 扩展子模块（见上表）
└── tests/                          # CLI、技能和扩展测试及评测
```

## 本地开发

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git
cd pi-buff
```

已有仓库拉取后执行 `git submodule update --init --recursive`。修改扩展时，先提交并推送子仓库分支，再更新主仓库的子模块指针。

```sh
npm ci && npm test                     # pibuff CLI
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests  # 技能、pi-flex-footer 和 pi-wake
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # 可选
```
