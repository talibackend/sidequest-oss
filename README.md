# sideQuest

Local-first MCP server that turns agent wait time into useful engineering work.

sideQuest runs one local daemon and exposes it through three views:

- an MCP stdio bridge for the agent client;
- an interactive terminal view (`sidequest-mcp tui`);
- a lightweight local web view (`sidequest-mcp web`).

It uses [OpenVisio MCP](https://www.npmjs.com/package/@openvisio/mcp) for codebase intelligence and
never indexes the repository itself.

> **Status:** Phase 1 domain foundation. The process model, shared contract, session/quest/alert
> state machine, idempotent action API, local store, and fake intelligence loop exist. Real OpenVisio
> recommendations, ranking, and the arcade arrive in later phases. See
> [`docs/plans/README.md`](./docs/plans/README.md).

## Requirements

- Node.js 20 or newer
- An MCP client for the agent view
- OpenVisio MCP configured for recommendations (optional in Phase 1)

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

| Command                | Purpose                               |
| ---------------------- | ------------------------------------- |
| `sidequest-mcp`        | MCP stdio bridge                      |
| `sidequest-mcp daemon` | Local daemon in the foreground        |
| `sidequest-mcp tui`    | Terminal view                         |
| `sidequest-mcp web`    | Print/open the local web view link    |
| `sidequest-mcp status` | Daemon, session, and OpenVisio health |
| `sidequest-mcp doctor` | Diagnose daemon and OpenVisio         |
| `sidequest-mcp init`   | Write an example MCP client config    |

## Local state

`~/.sidequest/` (mode `0700`; runtime file mode `0600`):

```text
runtime.json                  daemon discovery + bearer token
config.json                   OpenVisio connection
workspaces/<hash>/state.json  versioned workspace state
logs/daemon.log               content-free operational log
```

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
[`docs/client-matrix.md`](./docs/client-matrix.md).

## License

MIT
