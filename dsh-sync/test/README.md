# Tests

Run with a Node that has `zlib.zstd*` (22.15+); the Desktop runtime works:

```sh
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" test/core.test.mjs
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" test/lan.test.mjs
node test/client.test.mjs
```

- `core.test.mjs` — `projectKey` parity, ZIP round trip, real package build, header `cwd` rewrite, idempotent import into a temporary `DSH_HOME`.
- `lan.test.mjs` — offer / accept / upload handshake between two in-process instances, decline, busy and format refusals. UDP discovery needs two hosts; on one host the probe is skipped when another copy of the plugin shares port 53318.
- `client.test.mjs` — renders every dialog state with a fake React and checks the Host calls each action makes.
