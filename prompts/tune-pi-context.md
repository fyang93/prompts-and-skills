---
description: "Configure pi's global context limits and codemode using pricing cliffs and MRCR v2"
argument-hint: "[models...]"
---

Configure pi's global context/compaction settings (`~/.pi/agent/settings.json`, plus `~/.pi/agent/models.json` if overriding `contextWindow`). **Do not edit or create any files until I confirm.**

1. **Ask:** Target models: ${@:-none specified}. If none are specified, ask which models I use regularly. Mention this updates global config by default unless I specify otherwise.
2. **Research & Inspect:** Read existing `settings.json` and `models.json` (do not create them yet). For each model, verify latest data (don't guess; if offline, say so):
   - **Official pricing cliff** (e.g., 2x multiplier past 200k/272k) — *hard limit*
   - **MRCR v2** (sharp long-context drop?) — *soft reference*
3. **Propose:**
   - Per model, suggest `contextWindow` (capped at the pricing cliff or degradation knee; 300k–500k max even if no cliff). Leave `compaction.reserveTokens` (default `16384`) and `compaction.keepRecentTokens` (default `20000`) at defaults unless I want extra buffer against single-turn spikes (use `compaction.modelOverrides["<provider>/<modelId>"]` only if per-model overrides are needed).
   - Verify `maxTokens` fits within the chosen `contextWindow` if needed.
   - Ensure global codemode is configured in `settings.json` (add or update if missing/different; skip if already set): `defaultTools: ["+codemode"]` (or append `+codemode` to an existing list) and `codemode.mode: "only"`.
   - Show a concise table (`Model | Cliff | MRCR v2 | contextWindow | Trigger`) and the exact JSON diff for `settings.json` / `models.json`, then ask for confirmation.
4. **Apply:** After confirmation, merge the fields safely (preserve unrelated settings, valid JSON). Remind me to run `/reload` or restart pi, and briefly note that `codemode.mode: "only"` may affect interactive/streaming tools, image/multimodal returns, `tool_call`-name hooks, or weaker models writing JS tool calls.
