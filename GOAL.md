# pi-kit 项目目标

## 通用验收约束

- 所有需要进入 agent 上下文的信息（包括 skills、指令、架构/规范文档）必须通过 prompts/poteto/audit-agent-context.md 验收。
- 所有新增或修改的代码必须通过 prompts/khazix/reduce-architecture-entropy.md 验收。
- 每次更新 `main` 时，仅为本次变更的 `packages/` 下的包升版并发布到 npm。核对 npm 上的版本后才算发布完成；如遇阻，明确告知尚未发布的包和原因。

涉及以下扩展或技能时，先阅读并遵循对应的目标文档。

## 扩展（packages）

- `packages/pi-browse/`：.goals/packages/pi-browse.md
- `packages/pi-codex-plan/`：.goals/packages/pi-codex-plan.md
- `packages/pi-flex-footer/`：.goals/packages/pi-flex-footer.md
- `packages/pi-lark-bot/`：.goals/packages/pi-lark-bot.md
- `packages/pi-wake/`：.goals/packages/pi-wake.md

## 技能（skills）

- `skills/agent-link/`：.goals/skills/agent-link.md
- `skills/bilibili-download/`：.goals/skills/bilibili-download.md
- `skills/herdr-delegation/`：.goals/skills/herdr-delegation.md
- `skills/transcribe/`：.goals/skills/transcribe.md
