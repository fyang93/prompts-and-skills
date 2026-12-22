# pi-buff

[English](README.md)

> [!IMPORTANT]
> **不要用 `pi install` 安装 `pi-buff`。** 这里是 [Pi](https://pi.dev/) 扩展、技能和提示词的索引，不是一个 Pi 包。用下面的选择器按需安装，或单独安装[扩展](#安装-pi-扩展)或[技能](#安装技能)。

这些资源仅在 Pi 中验证过，其他 Agent Harness 可能需要适配。

## 使用 pibuff 管理资源

在目标项目目录运行 `npx pibuff` 或 `bunx pibuff`。如需从源码运行，可在本仓库执行 `npm ci`，再从目标目录运行 `node /path/to/pi-buff/cli/pibuff.mjs`。需要 Node.js 20.12+，安装扩展还需要 Pi 和 Git。

1. 选择 **Project** 或 **Global**。技能只安装到当前项目的 `.agents/skills/` 或用户的 `~/.agents/skills/`。提示词和扩展仍使用 `.pi/` 或 `~/.pi/agent/`（全局 Pi 目录可由 `PI_CODING_AGENT_DIR` 指定）。
2. 只勾选当前范围内已安装的资源，另一范围的状态仅供参考。用 ↑/↓ 浏览，空格切换，回车继续。勾选表示安装，取消勾选表示卸载，未改变的项不处理。
3. 核对安装和卸载清单，确认后才写入。扩展使用 `pi install` / `pi remove`，项目级操作需确认本次信任项目文件。外部管理的文件请用原安装工具卸载。

选择器同时检查两个范围，包括 `npx skills` 安装的技能、旧版 Pi 技能目录和已注册的扩展，也识别旧仓库名（`norepfy/pi-kit`、`norepfy/agent-kit`、`fyang93/agent-kit`、`fyang93/my-skills`）。匹配的资源跳过，不自动迁移。新技能和提示词旁的隐藏文件 `.pibuff-*.json` 记录安装时的内容哈希。可更新状态以本次 CLI 自带的内容为准，不联网查最新版，不自动覆盖本地修改、状态不明或已锁定的资源。

完成后重启 Pi 或运行 `/reload`。Pi 只加载受信任项目的本地资源。

用 `--help` 查看资源名称。资源参数只用于安装，不会卸载未列出的资源。传参只跳过对应的交互步骤，`'*'` 表示该类别全选。无交互终端时必须同时指定资源、范围和 `-y`（安装项目扩展时也表示本次信任项目文件）。

```sh
npx pibuff --skill transcribe agent-link --prompt sharpen
npx pibuff --skill transcribe --package pi-wake --project -y
npx pibuff --prompt '*' --global --yes
npx pibuff --all --project -y
```

## 安装 Pi 扩展

| 扩展 | 用途 | 安装命令 |
| --- | --- | --- |
| [pi-codex-plan](https://github.com/norepfy/pi-codex-plan) | 查看 Codex 额度和重置时间 | `pi install git:github.com/norepfy/pi-codex-plan` |
| [pi-flex-footer](https://github.com/norepfy/pi-flex-footer) | 自适应终端宽度的底栏 | `pi install git:github.com/norepfy/pi-flex-footer` |
| [pi-wake](https://github.com/norepfy/pi-wake) | 定时提醒和后台事件（Python 3.8+） | `pi install git:github.com/norepfy/pi-wake` |
| [pi-lark-bot](https://github.com/norepfy/pi-lark-bot) | 飞书 / Lark 机器人，仅在信任的项目里安装 | `pi install --local git:github.com/norepfy/pi-lark-bot` |
| [pi-search](https://github.com/norepfy/pi-search) | 搜索网页，读取页面及 PDF | `pi install git:github.com/norepfy/pi-search` |
| [pi-browse](https://github.com/norepfy/pi-browse) | 操作已登录的 Chrome，先读[信任边界](https://github.com/norepfy/pi-browse#readme) | `pi install git:github.com/norepfy/pi-browse` |

如果已安装旧版，用 `pi list` 查看来源，再用 `pi remove <旧来源>` 移除同名扩展（项目级安装加 `--local`）。

## 安装技能

以 `transcribe` 为例，`--skill` 指定要安装的单个技能：

```sh
bunx skills add norepfy/pi-buff --skill transcribe
# 没有 Bun 时：
npx skills add norepfy/pi-buff --skill transcribe
```

## 目录

```text
pi-buff/
├── cli/                            # pibuff 命令行安装器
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
├── tests/
│   ├── cli/                        # pibuff 命令行测试
│   ├── skills/                     # 按技能归类的测试和实验（含 bitter-lesson）
│   └── packages/                   # 扩展测试、评测脚本和实验数据
└── packages/                       # Pi 扩展包
    ├── pi-browse/                  # 直接操作已登录的 Chrome 标签页（需一次性安装 Chrome 扩展）
    ├── pi-codex-plan/              # 显示 Codex 额度、重置卡和重置预告
    ├── pi-flex-footer/             # 底栏随终端宽度显示模型和用量（Pi TUI）
    ├── pi-lark-bot/                # 飞书 / Lark 机器人（独立安装，herdr + Node.js 22+）
    ├── pi-search/                  # 公开网页搜索、正文和 PDF 阅读
    └── pi-wake/                    # 向 Pi 会话发送提醒和后台事件（Python 3）
```

## 本地开发

`packages/pi-*/` 是独立的 Git 子模块。测试和实验数据留在主仓库的 [tests/](tests/)，不随扩展或技能安装。例如，`bitter-lesson` 的实验记录在 [tests/skills/bitter-lesson/](tests/skills/bitter-lesson/)，扩展的测试和评测说明见 [tests/packages/](tests/packages/)。

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git
cd pi-buff
```

已有仓库在拉取后执行 `git submodule update --init --recursive`。在 Pi 中信任本项目后，[项目配置](.pi/settings.json) 会加载本地的扩展、技能和提示词。修改扩展时，先在子仓库的分支提交并推送，再在主仓库提交对应的子模块指针。

在仓库根目录按需运行检查：

```sh
npm ci && npm test                     # pibuff CLI
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests  # 技能、pi-flex-footer 和 pi-wake
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # 可选，隔离 Chrome 集成测试
```
