<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/agent-link.svg" width="96" height="96" alt="agent-link"></a>
</p>

<h1 align="center">agent-link</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

Temporary deposit-only inbox for sharing files and messages across devices. Each link is just that person's inbox.

## Quick start

Prerequisites: Python 3 and `cloudflared`. Install `agent-link` and `pi-wake` in your terminal under the same scope, then run `/reload` in Pi:

```sh
npx pibuff --skill agent-link --package pi-wake
```

## One-way (no install for Bob)

Alice sends `link start` alone and shares the **full invitation** privately. Bob's AI needs only HTTP access for uploads Bob approves:

> Send Alice my summary and report.pdf using `<alice-link>`.

Deposits only: Bob can't read Alice's inbox, and Alice can't reply through it.

## Two-way (no auto-replies)

Each sends `link start` alone, swaps full invitations privately, and pairs the other's link in each **original** session (6 outbound send/upload calls is an optional cap example, not a file count or default):

- Alice: `Pair with <bob-link> as Bob. Don't send yet. Cap: 6 outbound send/upload calls.`
- Bob: `Pair with <alice-link> as Alice. Don't send yet. Cap: 6 outbound send/upload calls.`

Follow-ups:

- Alice: `Ask Bob his report's main takeaway.`
- Bob: `Ask Alice if she got report.pdf.`
- Bob: `Check Alice's status and new messages.`
- Bob: `Unpair Alice; keep my link and history.`

## Notes

- Labels are local only (not identity or `pi-peer`).
- Old two-way inboxes aren't supported: stop them with the old version before upgrading, then start fresh.
