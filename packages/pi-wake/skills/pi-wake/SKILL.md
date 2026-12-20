---
name: pi-wake
description: Remind or wake this Pi conversation later, manage timers, or report completion of a background task. 定时提醒、周期唤醒、取消提醒。
---

Use the bundled CLI relative to this skill directory, not the project working directory:

- `<skill-dir>/scripts/pi-wake after 300 --label check_build` schedules one reminder in seconds. Use `every` for a recurring reminder.
- `<skill-dir>/scripts/pi-wake list` shows timers for this session. Use `cancel <id>` to remove one.
- `<skill-dir>/scripts/pi-wake emit --source build --kind finished` signals completion from a background process that inherited this session's environment.

Use short, non-sensitive labels (letters, digits, underscores or hyphens). Confirm scheduling only on success and keep the job ID for cancellation. If the listener is missing, ask the user to install the full pi-wake package and run `/reload`. Do not poll or keep a turn open while waiting.
