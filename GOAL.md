# pi-kit 项目目标

## 通用验收约束

- 所有需要进入 agent 上下文的信息（包括 skills、指令、架构/规范文档）必须通过 prompts/poteto/audit-agent-context.md 验收。
- 所有新增或修改的代码必须通过 prompts/khazix/reduce-architecture-entropy.md 验收。
- `packages/` 下的扩展各自使用独立 Git 仓库。先推送对应子仓库，再提交并推送主仓库的子模块指针。
- 所有子模块只保留用户安装、运行和使用所需的文件。测试、评测脚本、实验数据、开发文档等非交付内容统一放在主仓库 `pi-buff`，不得提交到子模块。

涉及以下扩展或技能时，先阅读并遵循对应的目标文档。

## 扩展（packages）

- `packages/pi-browse/`：.goals/packages/pi-browse.md
- `packages/pi-codex-plan/`：.goals/packages/pi-codex-plan.md
- `packages/pi-flex-footer/`：.goals/packages/pi-flex-footer.md
- `packages/pi-lark-bot/`：.goals/packages/pi-lark-bot.md
- `packages/pi-search/`：.goals/packages/pi-search.md
- `packages/pi-wake/`：.goals/packages/pi-wake.md

## 技能（skills）

- `skills/agent-link/`：.goals/skills/agent-link.md
- `skills/bilibili-download/`：.goals/skills/bilibili-download.md
- `skills/agent-delegation/`：.goals/skills/agent-delegation.md
- `skills/transcribe/`：.goals/skills/transcribe.md
