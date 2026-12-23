# 扩展开发与验证

[English](README.md)

先初始化子模块，再从主仓库根目录运行。`pi-flex-footer` 和 `pi-wake` 的 Python 测试由 `python3 -m unittest discover -s tests` 统一发现。其他扩展通过 `packages/` 工作区验证（Node.js 22.19+、npm）：

```sh
npm ci --prefix packages
npm run typecheck --prefix packages
npm test --prefix packages
```

`packages/` 是主仓库的私有 npm 工作区，测试位于 `tests/packages/` 并直接引用子模块源码；`npm ci --prefix packages` 会把 `packages/node_modules` 链接到 `tests/packages/node_modules` 供 Node 和 TypeScript 解析。可用 `npm run test:search --prefix packages` 单独执行一组（另有 `test:browse`、`test:plan`、`test:lark`、`test:compact`）。飞书测试使用模拟事件、`herdr` 和 Worker，不连接真实飞书账号或模型。

- [pi-browse](pi-browse/bench/)：[原生通信](pi-browse/native.md)。`npm run test:chrome --prefix packages` 在隔离的临时 Chrome 中运行，需要可执行的 `google-chrome` 或设置 `CHROME`。
- [pi-search](pi-search/bench/)：`python3 tests/packages/pi-search/bench/menu.py` 需要 Pi、Unix PTY 和包含 `c4ed9d5` 的子模块历史。线上评测可能消耗额度，不在默认测试内。

在 `tests/packages/pi-search` 可选运行：

```sh
node bench.mjs | uv run --with tiktoken python -c 'import json,sys,tiktoken; e=tiktoken.get_encoding("o200k_base"); print([(len(e.encode(a)),len(e.encode(b))) for a,b in json.load(sys.stdin)])'
```

向 Keenable 发送五个公开查询，按 Lite 0.16.0 的格式和本扩展分别渲染相同结果。只比较输出长度，不代表实际任务成功率或总成本。
