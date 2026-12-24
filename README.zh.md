# pi-buff

[English](README.md)

[Pi](https://pi.dev/) 扩展、技能和提示词索引（仅在 Pi 中验证）。

> [!IMPORTANT]
> 不要用 `pi install` 安装 `pi-buff`，它不是一个 Pi 包。请用下面的 `pibuff` 或单独安装。

## 快速开始

在目标项目目录运行 `npx pibuff` 或 `bunx pibuff`（需要 Node.js 22.20+；安装扩展还需要 Pi 和 Git）。

- 技能安装到 `.agents/skills/`（Project）或 `~/.agents/skills/`（Global）。
- 提示词和扩展使用 `.pi/` 或 `~/.pi/agent/`（可用 `PI_CODING_AGENT_DIR` 覆盖）。
- 勾选安装，取消勾选卸载。完成后重启 Pi 或运行 `/reload`。

```sh
npx pibuff --help
npx pibuff --skill transcribe --prompt sharpen
npx pibuff --all --project -y
npx pibuff@latest check
npx pibuff@latest update -y
```

<details>
<summary>CLI 说明</summary>

- **无交互终端：** `update` 需加 `-y`；安装还需指定范围（`-p`/`--project` 或 `-g`/`--global`）、`-y` 和资源参数。
- **范围与更新：** `check` 只读。`update` 先检查，默认只列出有更新或上次更新未完成的资源供选择。两者默认扫描 Project 与 Global 中已安装的资源，可用 `-p`/`--project`、`-g`/`--global` 或资源参数缩小范围。
- **目录刷新：** 通过 Git 从上游刷新资源列表（含 `--help`）。失败时回退到缓存或内置目录，不用旧副本更新提示词。
- **技能与提示词：** 技能由 `npx skills` 管理。提示词在交互式更新中默认不勾选，批量 `update -y` 默认跳过；勾选或显式传 `--prompt` 后覆盖本地内容。
- **扩展：** 安装、卸载和更新分别调用 `pi install`、`pi remove`、`pi update`。项目操作会信任项目配置（`--approve`），包括 `update -y`。Pi 更新可能清理本地改动并执行依赖安装，请只操作信任的项目和扩展。
- **从源码运行：** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`。

</details>

## 扩展

| 扩展 | 用途 | 安装命令 |
| --- | --- | --- |
| [pi-browse](https://github.com/norepfy/pi-browse) | 操作已登录的 Chrome（先读[信任边界](https://github.com/norepfy/pi-browse#readme)） | `pi install git:github.com/norepfy/pi-browse` |
| [pi-codex-plan](https://github.com/norepfy/pi-codex-plan) | 查看 Codex 额度和重置时间 | `pi install git:github.com/norepfy/pi-codex-plan` |
| [pi-compact](https://github.com/norepfy/pi-compact) | 长会话本地检查点与按需回查（零模型调用） | `pi install git:github.com/norepfy/pi-compact` |
| [pi-flex-footer](https://github.com/norepfy/pi-flex-footer) | 自适应终端宽度的底栏 | `pi install git:github.com/norepfy/pi-flex-footer` |
| [pi-goal](https://github.com/norepfy/pi-goal) | 用 `/goal` 自主推进目标，Esc 停止 | `pi install git:github.com/norepfy/pi-goal` |
| [pi-lark-bot](https://github.com/norepfy/pi-lark-bot) | 飞书 / Lark 机器人（仅信任的项目） | `pi install --local git:github.com/norepfy/pi-lark-bot` |
| [pi-search](https://github.com/norepfy/pi-search) | 搜索网页，读取页面及 PDF | `pi install git:github.com/norepfy/pi-search` |
| [pi-wake](https://github.com/norepfy/pi-wake) | 定时提醒和后台事件（Python 3.8+） | `pi install git:github.com/norepfy/pi-wake` |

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
