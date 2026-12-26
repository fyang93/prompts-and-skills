# pi-buff 项目目标

设计原则：**简单而健壮**。

## 通用验收约束

- **不做向后兼容。** 每个版本只保留当前版本所需的实现。变更接口、配置或数据格式时，同步更新仓库内的调用方、测试和文档，删除仅为兼容旧版本而存在的别名、分支和适配层。
- 所有需要进入 agent 上下文的信息（包括 skills、指令、架构/规范文档）必须通过 prompts/poteto/audit-agent-context.md 验收。
- 所有新增或修改的代码必须通过 prompts/khazix/reduce-architecture-entropy.md 验收。
- `packages/` 下的扩展各自使用独立 Git 仓库。先推送对应子仓库，再提交并推送主仓库的子模块指针。
- 所有子模块只保留用户安装、运行和使用所需的文件。测试、评测脚本、实验数据、开发文档等非交付内容统一放在主仓库 `pi-buff`，不得提交到子模块。
- 主仓库 `pi-buff` 及所有受管子项目均须提供中英双语文档（英文 `README.md`、中文 `README.zh.md`）；各项目同属 `pi-buff` 体系，图标与 README 的行文及视觉风格须保持一贯。

涉及以下组件时，先阅读并遵循对应的目标文档。

## CLI

- `cli/`（pibuff）：.goals/cli/pibuff.md

## 扩展（packages）

- 细微改动，以及不改变用户体验的内部重构，不单独提升版本号，也不写更新日志。
- 发布功能更新或缺陷修复时，提升扩展 `package.json` 的 `version`。
- 仅在重大改版（如核心功能或使用方式发生显著变化）时更新扩展根目录的 `CHANGELOG.md`，以对应版本号为二级标题（如 `## [0.3.0]`），简述用户可感知的变化。

- `packages/pi-browse/`：.goals/packages/pi-browse.md
- `packages/pi-codex/`：.goals/packages/pi-codex.md
- `packages/pi-compact/`：[长会话连续工作与记忆质量验收](.goals/packages/pi-compact.md)（容量、任务正确性和历史回查必须分别验证）
- `packages/pi-footer/`：.goals/packages/pi-footer.md
- `packages/pi-goal/`：.goals/packages/pi-goal.md
- `packages/pi-lark/`：.goals/packages/pi-lark.md
- `packages/pi-peer/`：.goals/packages/pi-peer.md
- `packages/pi-search/`：.goals/packages/pi-search.md
- `packages/pi-wake/`：.goals/packages/pi-wake.md

## 技能（skills）

- `skills/agent-link/`：.goals/skills/agent-link.md
- `skills/bilibili-download/`：.goals/skills/bilibili-download.md
- `skills/agent-delegation/`：.goals/skills/agent-delegation.md
- `skills/bitter-lesson/`：.goals/skills/bitter-lesson.md
- `skills/transcribe/`：.goals/skills/transcribe.md
