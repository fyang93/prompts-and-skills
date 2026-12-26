<p align="center">
  <img src="assets/pi-buff.svg" width="144" height="144" alt="Pi 增益药水">
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  让 <a href="https://pi.dev/">Pi</a> 在长任务里稳住进度、验证结果并回到原会话汇报。<br>
  <a href="README.md">English</a>
</p>

**[浏览扩展、技能、提示词和工作流示例 →](https://github.com/norepfy/pi-buff/blob/main/CATALOG.zh.md)**

## 快速开始

在目标项目运行 `npx pibuff` 或 `bunx pibuff`（需要 Node.js 22.20+ 和 Git；扩展另需 Pi）。勾选安装，取消勾选即可卸载。`pi-buff` 是资源目录，不是 `pi install` 包。

> [!IMPORTANT]
> 项目级扩展操作会传入 `--approve`，在本次命令中信任项目文件。仅在可信项目中操作。连接已登录 Chrome 前，先读 [pi-browse 信任边界](https://github.com/norepfy/pi-browse#readme)。

选择安装范围并确认，完成后运行 `/reload` 或重启 Pi。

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
