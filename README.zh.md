<p align="center">
  <a href="assets/pi-buff-family.png"><img src="assets/pi-buff.svg" width="144" height="144" alt="Pi 增益药水"></a>
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  让 <a href="https://pi.dev/">Pi</a> 在长任务里稳住进度、验证结果并回到原会话汇报。<br>
  <a href="README.md">English</a>
</p>

> `/goal` 修好仪表盘刷新后丢失筛选条件的问题。在我已登录的 Chrome 里验证，用 pi-wake 在后台跑测试，跑完在这里告诉我结果。不要推送。

**pi-goal** 盯住目标推进，**pi-browse** 在浏览器里验证。上下文快满时，**pi-compact** 生成[本地检查点](https://github.com/norepfy/pi-buff/blob/main/tests/packages/pi-compact/README.zh.md)，零模型调用，原始输出仍可回查。**pi-wake** 把后台测试结果送回原会话。

## 快速开始

在目标项目运行 `npx pibuff` 或 `bunx pibuff`（Node.js 22.20+；扩展另需 Pi 和 Git）。勾选安装，取消勾选即可卸载。`pi-buff` 是资源目录，不是 `pi install` 包。

> [!IMPORTANT]
> 项目级扩展操作会传入 `--approve`，在本次命令中信任项目文件。仅在可信项目中操作。连接已登录 Chrome 前，先读 [pi-browse 信任边界](https://github.com/norepfy/pi-browse#readme)。

一次安装上面四个扩展（Pi 1.10+、Chrome 120+、Python 3.8+）：

```sh
npx pibuff --package pi-goal pi-browse pi-compact pi-wake
```

选范围、确认，运行 `/reload`（或重启 Pi），再运行 `/setup-browse`。

<details>
<summary>CLI 示例、路径与更新说明</summary>

- **路径：** 技能 → `.agents/skills/` 或 `~/.agents/skills/`；提示词与扩展 → `.pi/` 或 `~/.pi/agent/`（可用 `PI_CODING_AGENT_DIR` 覆盖）。
- **常用：** `npx pibuff --help` · `npx pibuff --skill transcribe --prompt sharpen` · `npx pibuff@latest check` · `npx pibuff@latest update`
- **无交互终端：** `update` 需加 `-y`；安装另需 `-p`/`--project` 或 `-g`/`--global`、`-y` 和资源参数。
- **范围与更新：** `check` 只读。`update` 先检查，默认只列有更新或中断的资源。两者默认扫描 Project 与 Global，可用 `-p`/`-g` 或参数缩小范围。
- **固定 CLI vs 上游：** 连 `--help` 都会通过 Git 刷新目录。固定 `pibuff` 只锁 CLI，不锁资源。刷新失败时回退缓存或内置目录，不拿旧副本更新提示词。
- **技能与提示词：** 技能走 `npx skills`。提示词更新需显式勾选或传 `--prompt` 覆盖；批量 `update -y` 默认跳过。
- **扩展：** 调用 `pi install`/`remove`/`update`。项目操作会传 `--approve`（含 `update -y`），Pi 更新可能丢弃本地改动并安装依赖。
- **从源码运行：** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`

</details>

## 常见使用流程

使用 `pi-buff` 的一种典型方式是：先用 `bitter-lesson` 定好目标，再用 `/goal` 持续推进执行，过程中按需把其他扩展、技能和提示词拉进来做方案讨论、后台验证与交叉审核：

<p align="center">
  <img src="assets/workflow.zh.svg" alt="pi-buff 典型开发工作流：设定 GOAL.md、方案讨论与分工、/goal 推进实现、验证与回归、Claude 与 agy 交叉审核后推送。" width="100%">
</p>

### 典型案例：端到端完成一次功能改造或重构

1. **用 [bitter-lesson](skills/bitter-lesson/SKILL.md) 设定 `GOAL.md`**  
   让 Pi 创建或更新项目根目录的 `GOAL.md`（多目标项目可按模块拆分到 `.goals/<topic>.md`），只写清**预期结果**、**硬约束**和**可观测的验收标准**，避免把实现步骤写死。遇到边界不清的设计，可以先通过 [agent-delegation](skills/agent-delegation/README.zh.md) 拉 `claude`、`agy` 一起讨论（例如：*“先和 Claude、agy 圆桌讨论把目标定下来，让 agy 执笔更新 `GOAL.md`”*）。也可以在 `GOAL.md` 里直接挂上 [`audit-agent-context.md`](prompts/poteto/audit-agent-context.md) 或 [`reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md) 作为固定验收门禁。

2. **通过 `/goal`（[pi-goal](https://github.com/norepfy/pi-goal)）启动并推进执行**  
   在目标里直接写清验证方式和审核门禁，让 Pi 持续推进直到达标：

   > `/goal` 按 `GOAL.md` 推进这次改动。先和 Claude 确认方案再动手；改完用真实数据和实验结果证明相对改前有收益；最后交给 Claude 和 agy 交叉审核，双方验收通过再 push。

3. **让 `pi-buff` 的其他组件在过程中协同参与**
   - **方案讨论、分工与交叉审核（[agent-delegation](skills/agent-delegation/README.zh.md)）：** 在 Herdr/Tern 中分派 `claude`、`agy`、`codex` 或子 Pi 会话，做方案取舍、并行开发（例如代码与文案/上下文文档分工）以及独立终审。
   - **后台长任务与回传（[pi-wake](https://github.com/norepfy/pi-wake)）：** 把耗时的测试、评测或异步委派放到后台跑，结束后自动唤醒当前会话汇报。
   - **长会话连续性（[pi-compact](https://github.com/norepfy/pi-compact)）：** 上下文快满时零模型调用生成本地检查点，同时保留原始工具输出与回执可随时回查。
   - **真实验证与查证（[pi-browse](https://github.com/norepfy/pi-browse)、[pi-search](https://github.com/norepfy/pi-search)）：** 在已登录的 Chrome 里验证前端改动，或检索网页与 PDF 资料。
   - **跨会话 / 跨设备协作（[pi-peer](https://github.com/norepfy/pi-peer)、[agent-link](#agent-link)）：** 用 `pi-peer` 在本机命名 Pi 会话之间传话，用 `agent-link` 通过临时投递链接跨设备收发文件与消息。

4. **安装这套流程常用组合**

   ```sh
   npx pibuff --skill bitter-lesson agent-delegation --package pi-goal pi-wake pi-compact pi-browse
   ```

   *（如需同样的验收门禁提示词，可再加 `--prompt audit-agent-context reduce-architecture-entropy`。）*

## 扩展（9）

除了使用 `pibuff`（Git），你也可以直接从 npm 安装已发布的包，例如 `pi install npm:pi-buff-peer`（并非所有包都已发布到 npm；每个包仅选一种来源，切换前请先在原安装范围移除旧来源）。

| | 扩展 | 用途 |
| --- | --- | --- |
| <img src="assets/pi-browse.png" width="36" height="36" alt=""> | [pi-browse](https://github.com/norepfy/pi-browse) | `/setup-browse` 连接已登录 Chrome（[信任边界](https://github.com/norepfy/pi-browse#readme)） |
| <img src="assets/pi-codex.png" width="36" height="36" alt=""> | [pi-codex](https://github.com/norepfy/pi-codex) | 查看 Codex 额度和重置时间 |
| <img src="assets/pi-compact.png" width="36" height="36" alt=""> | [pi-compact](https://github.com/norepfy/pi-compact) | 本地检查点与回查（零模型调用） |
| <img src="assets/pi-footer.png" width="36" height="36" alt=""> | [pi-footer](https://github.com/norepfy/pi-footer) | 自适应宽度终端底栏 |
| <img src="assets/pi-goal.png" width="36" height="36" alt=""> | [pi-goal](https://github.com/norepfy/pi-goal) | `/goal` 推进目标，Esc 停止 |
| <img src="assets/pi-lark.png" width="36" height="36" alt=""> | [pi-lark](https://github.com/norepfy/pi-lark) | 飞书 / Lark 机器人（仅限可信项目） |
| <img src="assets/pi-peer.png" width="36" height="36" alt=""> | [pi-peer](https://github.com/norepfy/pi-peer) | 同账号本机命名 Pi 会话互发 |
| <img src="assets/pi-search.png" width="36" height="36" alt=""> | [pi-search](https://github.com/norepfy/pi-search) | 网页搜索、读网页与 PDF（`/setup-search`） |
| <img src="assets/pi-wake.png" width="36" height="36" alt=""> | [pi-wake](https://github.com/norepfy/pi-wake) | 定时与后台事件提醒（Python 3.8+） |

## 技能（5）

| | 技能 | 用途 |
| --- | --- | --- |
| <img src="assets/agent-delegation.png" width="36" height="36" alt=""> | [agent-delegation](skills/agent-delegation/README.zh.md) | 在 Herdr 或 Tern 分派任务（Bun 或 Node.js 22.19+） |
| <img src="assets/agent-link.png" width="36" height="36" alt=""> | [agent-link](#agent-link) | 跨设备临时收件箱（[SKILL.md](skills/agent-link/SKILL.md)） |
| <img src="assets/bilibili-download.png" width="36" height="36" alt=""> | [bilibili-download](skills/bilibili-download/SKILL.md) | 下载可访问的 B 站视频为 MP4（Python 3） |
| <img src="assets/bitter-lesson.png" width="36" height="36" alt=""> | [bitter-lesson](skills/bitter-lesson/SKILL.md) | 围绕项目目标验证假设 |
| <img src="assets/transcribe.png" width="36" height="36" alt=""> | [transcribe](skills/transcribe/SKILL.md) | 豆包云端转写（Python 3 + FFmpeg；上传音频） |

单独安装技能：`bunx skills add norepfy/pi-buff --skill transcribe`（或 `npx skills ...`）。

## agent-link

用于跨设备收发文件和消息的临时投递收件箱。每条链接只代表本人的收件箱。

前置条件：Python 3 和 `cloudflared`。在终端同一作用域下安装 `agent-link` 和 `pi-wake`，再在 Pi 中运行 `/reload`：

```sh
npx pibuff --skill agent-link --package pi-wake
```

**单向（Bob 无需安装）：** Alice 单独发送 `link start`，再私下转发**完整邀请**。Bob 的 AI 只需能通过 HTTP 上传 Bob 同意发送的内容：

> 用 `<alice-link>` 把摘要和 report.pdf 发给 Alice。

仅支持投递：Bob 无法读取 Alice 的收件箱，Alice 也无法通过此链接回复。

**双向（不会自动回复）：** 双方各自单独发送 `link start`，私下互换完整邀请，再在各自**原会话**中配对对方链接（6 次对外发送/上传调用仅为可选示例上限，非文件数或默认值）：

- Alice：`和 <bob-link> 配对，备注为 Bob。先别发。上限：6 次对外发送/上传调用。`
- Bob：`和 <alice-link> 配对，备注为 Alice。先别发。上限：6 次对外发送/上传调用。`

跟进示例：

- Alice：`问 Bob 这份报告的主要结论是什么。`
- Bob：`问 Alice 收到 report.pdf 没。`
- Bob：`查看 Alice 的状态和新消息。`
- Bob：`解除 Alice 配对，保留我的链接和历史。`

备注名仅本地有效（不代表身份，不写入 `pi-peer`）。旧版双向收件箱已不支持：升级前先用旧版本停止，再重新创建。

## 提示词

[`prompts/`](prompts/) 下的斜杠命令：`setup-flake.md`（Nix flake + direnv）、`tune-pi-context.md`（上下文与 codemode）、[`khazix/reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md) 与 [`poteto/`](prompts/poteto/)（`audit-agent-context.md`、`reframe.md`、`sharpen.md`）。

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
