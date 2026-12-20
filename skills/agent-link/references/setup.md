# agent-link setup guide

Read this only when `receive` returns `needs_setup: true` (or the user asks to reconfigure the upload hostname).
Do not repeat this guide in normal use.

## What setup does

`agent-link` publishes temporary links through a Cloudflare named tunnel on a hostname such as
`link.example.com`. Setup creates/reuses a Cloudflare tunnel, creates a DNS CNAME record for the
hostname, and writes the local config `~/.config/agent-link/.env`:

    AGENT_LINK_TUNNEL=agent-link
    AGENT_LINK_HOSTNAME=link.example.com

A fixed named-tunnel hostname is also what makes a session link reusable across stop/resume; quick
tunnel links get a new random URL when restarted.

Requirements:
- `cloudflared` on PATH (or `AGENT_LINK_CLOUDFLARED`); common Nix installs are also discovered.
  Install if missing, e.g. `nix shell nixpkgs#cloudflared`, `brew install cloudflared`.
- A domain whose DNS zone is managed by Cloudflare (the free plan is enough).
- A hostname (subdomain) to dedicate to agent-link.

## One-time setup (agent and user)

1. Ask the user which Cloudflare-managed hostname to use, for example `link.example.com`.
   Do not invent one. The tunnel name defaults to `agent-link`.
   If an older `send-me` project exists, its hostname/tunnel in `../send-me/.env` may be reused,
   but confirm with the user before reusing.
2. Run:

       skills/agent-link/scripts/agent-link setup <hostname>

   (Use the script's absolute path when running from elsewhere.)
3. If `~/.cloudflared/cert.pem` is missing, the command runs `cloudflared tunnel login` and opens
   a browser window. Wait for the user to finish logging in and pick the zone that owns the hostname.
   If the terminal appears stuck after "you can close this window", press Ctrl+C and rerun the
   setup command; setup is idempotent.
4. The command outputs JSON with `ok: true, configured: true` after it has:
   - reused/created the named tunnel,
   - routed the DNS CNAME (`cloudflared tunnel route dns --overwrite-dns <tunnel> <hostname>`),
   - written `~/.config/agent-link/.env`.
5. Retry `receive`. Subsequent runs read the config automatically, so this guide is not needed again.

## Manual equivalent / troubleshooting

If the automated command cannot be used, the equivalent commands are:

    cloudflared tunnel login
    cloudflared tunnel create agent-link            # skip if it already exists
    cloudflared tunnel route dns --overwrite-dns agent-link link.example.com

then write the two config lines shown above to `~/.config/agent-link/.env`.
`AGENT_LINK_CONFIG` can point to a different config file.

Common failures:
- `cloudflared not found`: install it or set `AGENT_LINK_CLOUDFLARED`.
- Domain zone not listed during login: the domain's nameservers are not managed by Cloudflare;
  the user must add the domain to Cloudflare first.
- DNS route fails because a record exists: the `--overwrite-dns` flag replaces it; re-run setup.
- Login hangs after browser approval: Ctrl+C and rerun.

Security note: anyone with a live link can exchange messages/files and close it during the session.
Cloudflare terminates TLS on the public endpoint; do not use it for data that must not transit Cloudflare.
