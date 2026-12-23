# pi-browse benchmark

[简体中文](README.zh.md)

Paired Linux benchmark comparing `pi-browser-use-lite@0.8.0` against the working tree (`../../../../packages/pi-browse/src/index.ts` and `../../../../packages/pi-browse/chrome/`) inside an isolated Pi CLI and headless Chrome profile.

Requires Node.js 22.19+, npm, Pi (tested on 1.10.0), and Chrome with CDP `Extensions.loadUnpacked` support (default `google-chrome`, override with `CHROME`).

## Quick run

```sh
cd tests/packages/pi-browse/bench
node --test metrics.test.mjs fixture.check.mjs
node run.mjs smoke

# Full paired run against a frozen previous version (calls a real model)
node run.mjs run --arm pair --previous /absolute/path/to/old/pi-browse \
  --model opencode/deepseek-v4.1-flash --thinking low --repeat 2 --timeout 100 --out /tmp/browse-pair.jsonl
node report.mjs /tmp/browse-pair.jsonl
```

## Full methodology & records

See [README.zh.md](README.zh.md) for the complete Chinese methodology, ablation rule (`lean` vs `guided` vs `lite`), scenario assertions (`idle`, `resume`, `work/first`, `work/continuous`), metrics accounting, and four-way race instructions.

Related reports: [RESULTS.md](RESULTS.md) · [ACCEPTANCE.md](ACCEPTANCE.md) · [OVERLAY.md](OVERLAY.md) · [LIVE.md](LIVE.md) · [VISIBILITY.md](VISIBILITY.md) · [DEEPSEEK.md](DEEPSEEK.md).
