<p align="center">
  <a href="assets/pi-buff-family.png"><img src="assets/pi-buff.svg" width="144" height="144" alt="Pi 增益药水"></a>
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  让 <a href="https://pi.dev/">Pi</a> 在长任务里稳住进度、验证结果并回到原会话汇报。<br>
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="assets/workflow.zh.svg" alt="pi-buff 典型开发工作流：设定 GOAL.md、方案讨论与分工、/goal 推进实现、验证与回归、Claude 与 agy 交叉审核后推送。" width="100%">
</p>

用 [bitter-lesson](skills/bitter-lesson/SKILL.md) 定好 `GOAL.md`，通过 [agent-delegation](skills/agent-delegation/README.zh.md) 拉 Claude / agy 协同，再用 `/goal` 推进：

> `/goal` 按 `GOAL.md` 推进改动。先和 Claude 确认方案，改完用测试对比证明收益，最后交给 Claude 和 agy 交叉审核通过再 push。

## 快速开始

在目标项目运行 `npx pibuff` 或 `bunx pibuff`（需要 Node.js 22.20+ 和 Git；扩展另需 Pi）。勾选安装，取消勾选即可卸载。`pi-buff` 是资源目录，不是 `pi install` 包。

> [!IMPORTANT]
> 项目级扩展操作会传入 `--approve`，在本次命令中信任项目文件。仅在可信项目中操作。连接已登录 Chrome 前，先读 [pi-browse 信任边界](https://github.com/norepfy/pi-browse#readme)。

一次安装上面这套工作流常用组合（Pi 1.10+、Chrome 120+、Python 3.8+）：

```sh
npx pibuff --skill bitter-lesson agent-delegation --package pi-goal pi-wake pi-compact pi-browse
```

选范围、确认，运行 `/reload`（或重启 Pi），再运行 `/setup-browse`。*（如需在 `GOAL.md` 里挂验收门禁，可加 `--prompt audit-agent-context reduce-architecture-entropy`。）*

<details>
<summary>CLI 示例、路径与更新说明</summary>

- **路径：** 技能 → `.agents/skills/` 或 `~/.agents/skills/`；提示词与扩展 → `.pi/` 或 `~/.pi/agent/`（可用 `PI_CODING_AGENT_DIR` 覆盖）。
- **常用：** `npx pibuff --help` · `npx pibuff@latest check` · `npx pibuff@latest update`
- **无交互终端：** `update` 需加 `-y`；安装另需 `-p`/`--project` 或 `-g`/`--global`、`-y` 和资源参数。
- **范围与更新：** `check` 只读。`update` 先检查，默认只列有更新或中断的资源。两者默认扫描 Project 与 Global，可用 `-p`/`-g` 或参数缩小范围。
- **固定 CLI vs 上游：** 连 `--help` 都会通过 Git 刷新目录。固定 `pibuff` 只锁 CLI，不锁资源。刷新失败时会提示并使用已验证的本地缓存，跳过提示词更新；没有可用缓存则报错。
- **技能与提示词：** 技能走 `npx skills`。提示词更新需显式勾选或传 `--prompt` 覆盖；批量 `update -y` 默认跳过。
- **扩展：** 调用 `pi install`/`remove`/`update`。项目操作会传 `--approve`（含 `update -y`），Pi 更新可能丢弃本地改动并安装依赖。
- **从源码运行：** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`

</details>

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

| 斜杠命令 | 用途 |
| --- | --- |
| [`/setup-flake`](prompts/setup-flake.md) | 用 `flake.nix` 和 `.envrc` 配置 Nix 开发环境。 |
| [`/tune-pi-context`](prompts/tune-pi-context.md) | 配置 Pi 的上下文上限和 codemode。 |
| [`/reduce-architecture-entropy`](prompts/khazix/reduce-architecture-entropy.md) | 分步重构，每次改动都验证行为。 |
| [`/audit-agent-context`](prompts/poteto/audit-agent-context.md) | 审查给 Agent 的指令，把可自动检查的规则移入代码或测试。 |
| [`/reframe`](prompts/poteto/reframe.md) | 用领域术语重写需求描述。 |
| [`/sharpen`](prompts/poteto/sharpen.md) | 在不扩大范围的前提下，细化任务和验收标准。 |

<details>
<summary>本地开发</summary>

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git && cd pi-buff
# 已有仓库：git submodule update --init --recursive
npm ci && npm test
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # 可选
```

更新扩展时先提交并推送子仓库分支，再更新主仓库指针。

</details>
