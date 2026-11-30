# sideQuest

Local-first MCP server that turns agent wait time into useful engineering work.

sideQuest runs one local daemon and exposes it through three views:

- an MCP stdio bridge for the agent client;
- an interactive terminal view (`sidequest-mcp tui`);
- a lightweight local web view (`sidequest-mcp web`).

It uses [OpenVisio MCP](https://www.npmjs.com/package/@openvisio/mcp) for codebase intelligence and
never indexes the repository itself.

> **Status:** `0.1.0` release candidate. All planned phases 0–7 are implemented locally: domain,
> OpenVisio intelligence, recommendation engine, MCP agent view, TUI, web view with the arcade, and
> acceptance/audit records. Publication is approval-gated and remains a manual release step. See
> [`docs/plans/README.md`](./docs/plans/README.md) and [`docs/acceptance-report.md`](./docs/acceptance-report.md).

## Requirements

- Node.js 20 or newer
- An MCP client for the agent view
- OpenVisio MCP configured for recommendations

## Quick start

```bash
npm ci
npm run check

# Terminal 1 — daemon (auto-started by the other commands if omitted)
npx . daemon

# Terminal 2 — terminal view
npx . tui

# Terminal 3 — web view (prints a one-time authenticated URL)
npx . web

# Health
npx . status
npx . doctor
```

Connect an MCP client to `npx sidequest-mcp` (stdio). The bridge auto-starts the daemon.

## Commands

| Command                | Purpose                                 |
| ---------------------- | --------------------------------------- |
| `sidequest-mcp`        | MCP stdio bridge                        |
| `sidequest-mcp daemon` | Local daemon in the foreground          |
| `sidequest-mcp tui`    | Terminal view                           |
| `sidequest-mcp web`    | Print/open the local web view link      |
| `sidequest-mcp status` | Daemon, session, and OpenVisio health   |
| `sidequest-mcp doctor` | Diagnose daemon and OpenVisio           |
| `sidequest-mcp init`   | Write/show an example MCP client config |

Client examples:

```bash
sidequest-mcp init --print                    # generic MCP server JSON
sidequest-mcp init --client claude-desktop    # Claude Desktop path + JSON
sidequest-mcp init --client cursor            # Cursor path + JSON
sidequest-mcp init --client vscode            # VS Code mcp.json
```

## Local state

`~/.sidequest/` (mode `0700`; runtime file mode `0600`):

```text
config.json                        OpenVisio connection
workspaces/<hash>/state.json       versioned workspace state
workspaces/<hash>/runtime.json     daemon discovery + bearer token
workspaces/<hash>/.lock            live daemon lock
logs/daemon.log                    content-free operational log
```

Each workspace gets one daemon and one discovery file, so daemons for different workspaces can run side by side under the same home.

Only the daemon writes state. Writes are atomic, and corrupt state is backed up before reset.

Set `SIDEQUEST_HOME` to use a different directory. Delete the directory to clear local state.

## Safety boundaries

- Binds `127.0.0.1` only.
- Web uses a one-time token exchange and an HttpOnly, `SameSite=Strict` cookie.
- No telemetry by default; logs contain no code, task titles, or paths.
- No automatic code edits, shell commands, or agent approvals.
- No repository indexing or OpenVisio duplication.

## Development

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run check
```

Architecture and phased delivery live in [`docs/plans/`](./docs/plans/). Product scope is in
[`docs/product.md`](./docs/product.md); the frozen view/action contract is in
[`docs/contract.md`](./docs/contract.md); client support is in
[`docs/client-matrix.md`](./docs/client-matrix.md). View guides: [`docs/tui.md`](./docs/tui.md),
[`docs/web.md`](./docs/web.md), [`docs/arcade.md`](./docs/arcade.md). Audits and the acceptance
report are in [`docs/audits/`](./docs/audits/) and [`docs/acceptance-report.md`](./docs/acceptance-report.md).

## Recommendation quality

```bash
npm run eval:recommendations
```

The harness runs 30 labeled scenarios and enforces top-3 quality, conflict safety, dedupe,
time-fit, and explanation coverage.

## License

MIT
