# 扩展测试与评测

[English](README.md)

`tests/packages/` 存放 `pi-buff` 扩展的验证与评测入口。默认测试离线运行（使用模拟或隔离临时配置）；线上评测可能消耗额度，不包含在默认测试内。

## 本地验证

先初始化子模块，再从主仓库根目录运行（Node.js 22.19+、npm）：

```sh
npm ci --prefix packages
npm run typecheck --prefix packages
npm test --prefix packages
```

- `packages/` 是主仓库的私有 npm 工作区，测试位于 `tests/packages/` 并直接引用子模块源码；`npm ci --prefix packages` 会把 `packages/node_modules` 链接到 `tests/packages/node_modules` 供 Node 和 TypeScript 解析。
- 单独运行一组：`npm run test:search --prefix packages`（另有 `test:browse`、`test:codex`、`test:lark`、`test:compact`）。
- `pi-footer` 和 `pi-wake` 的 Python 测试：`python3 -m unittest discover -s tests`。
- 飞书测试使用模拟事件、`herdr` 和 Worker，不连接真实飞书账号或模型。

## 真实会话和对照

[九项扩展的验收复核与局限](session-audit.zh.md) · [English](session-audit.md)

默认测试只用临时夹具。以下命令**显式读取本机历史**，仅输出聚合统计。参数依次为 Pi 会话根目录、文件修改时间上界、会话开始时间分界。改用自己的日期；同一会话继续写入后可能不再入样。

```sh
node tests/packages/session-audit.mjs "$HOME/.pi/agent/sessions" 2026-12-26T13:40Z 2026-12-20T00:00Z
node tests/packages/pi-search/bench/acceptance-summary.mjs tests/packages/pi-search/bench/comparison-shared.jsonl
```

回放不执行历史命令、请求外站或调用模型。无合格会话、解析失败或关键安全检查失败时返回非零状态。对照汇总每次只读一份同条件的试验文件，按任务配对，不把重跑当新题。

## 分扩展检查与评测

- **[pi-browse](pi-browse/bench/)**（[原生通信](pi-browse/native.md)）：`npm run test:chrome --prefix packages` 在隔离的临时 Chrome 中运行，需要可执行的 `google-chrome` 或设置 `CHROME`。
- **[pi-search](pi-search/bench/)**：`python3 tests/packages/pi-search/bench/menu.py` 需要 Pi、Unix PTY 和包含 `c4ed9d5` 的子模块历史。

## 可选：线上输出长度对照

> [!NOTE]
> 会向 Keenable 发送五个公开查询。只比较渲染后的输出长度，不代表实际任务成功率或总成本。

在 `tests/packages/pi-search` 运行：

```sh
node bench.mjs | uv run --with tiktoken python -c 'import json,sys,tiktoken; e=tiktoken.get_encoding("o200k_base"); print([(len(e.encode(a)),len(e.encode(b))) for a,b in json.load(sys.stdin)])'
```

按 Lite 0.16.0 的格式和本扩展分别渲染同一组 Keenable 结果。
