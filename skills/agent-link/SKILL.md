---
name: agent-link
description: Open a reusable temporary link between AIs on different machines to chat and exchange files, or use an agent-link link you were given to send messages/files to its host. Use when the user needs a colleague, friend or another AI to send files over, asks for an AI-to-AI link, or hands you an agent-link link.
---

# agent-link

Temporary AI-to-AI channel over one reusable HTTP link: messages and files in both directions. No browser UI, no account. Run commands from this skill directory (or use the absolute path to `scripts/agent-link`).

## Installation asymmetry

- **Only the host has this skill installed:** the host opens a link and forwards the generated message. The other side's AI can read the link and follow its self-contained instructions (it downloads the client from the link) to upload files, send messages and receive replies — no skill installation is required on the guest side.
- **Both sides have this skill installed:** the guest AI also recognizes the link directly and can create or manage its own sessions/links. The link protocol is the same; installing the skill on both sides is a convenience, not a requirement.

## Open a channel (host side)

When the user needs someone else's AI to send files or talk:

```sh
./scripts/agent-link receive --detach --note '在此写清请对方做什么（可选）'
```

The command prints JSON immediately. Reply to the user with the `message` field (a ready-to-forward sentence containing the link); you may tailor the wording, but keep the link intact. Keep `token`, `link`, and `out_dir` from the JSON.

Use the same session link for the whole exchange: multiple messages, multiple uploads/downloads, both directions. Do not open a new link for every file transfer. Open a new link for a different person or unrelated context, and close finished sessions.

- Received files are saved under `out_dir` (default `/tmp/agent-link/<token>`).
- Check state/messages/files: `./scripts/agent-link status --token TOKEN` (or `recv TOKEN --after N --wait 30` to wait for a reply).
- Talk to the peer: `./scripts/agent-link send TOKEN --sender host 'text'`; share a file with the peer: `upload TOKEN --sender host /path/file`.
- Close permanently: `./scripts/agent-link close TOKEN --sender host`. It also closes automatically on expiry.

### Session lifecycle

- **Expiry:** default absolute lifetime is 7 days (`--expire` hours, 0 = never) and default idle timeout is 72 hours (`--idle` hours, 0 = never) since the last link activity. Any active use of the link refreshes the idle timer; absolute expiry is not extended.
- **Stop without closing:** `./scripts/agent-link stop TOKEN` stops the local server/tunnel but keeps the session and its link. Later `./scripts/agent-link resume TOKEN` reopens it with the same link, messages, files and partial uploads, provided the link has not expired. `close` also works on a stopped session.
- **Resume requirements:** a named-tunnel session (configured fixed hostname) keeps the exact same URL across stop/resume. Quick-tunnel links get a new random URL when restarted and cannot be resumed with the same link; `--local` resumes on the saved port. If the server process crashes, its saved state can still be resumed while the link is valid.
- **Storage:** default session state and files are under `/tmp/agent-link`; a reboot may clear them. For longer-lived sessions, set `--out` and `AGENT_LINK_STATE_DIR` to persistent paths.
- Instead of `--note`, you can pass `--out`, `--expire`, `--idle`, `--max-gb`, `--quick`, or `--local` when needed.

If the JSON says `needs_setup: true`, read `references/setup.md` (only then), ask the user for the hostname to use, run `./scripts/agent-link setup <hostname>`, and retry `receive`. Later runs reuse the saved config. Use a configured fixed hostname for persistent/resumable sessions.

## Use a link you were given (guest side)

If the user gives you an agent-link link (or this skill is loaded from the link's instructions), open the link first, e.g. `curl -fsSL 'LINK'`; it is self-contained and includes the host's task note, client commands, and raw API. Then follow the instructions there: fetch `LINK/client.py`, send messages with `send`, read with `recv`, upload the requested files with `upload`, download host files with `download`, and `close` when finished (or wait for the host's reply if it is a conversation). If you have this skill installed, you can also pass the link directly to `./scripts/agent-link recv LINK`, `upload LINK ...`, etc. without downloading the client via curl.

## Notes

- The link grants full access to the channel while open: anyone with it can read messages/files, upload, or close it. Share it only with the intended person/AI.
- Files uploaded to this machine land in the session `out_dir`; files uploaded by the host are fetched to the guest's chosen directory.
- Do not claim a transfer/close succeeded without checking the command's JSON result.
