# Changelog

## 0.1.0 — release candidate

### Added

- Recommendation engine with time fit, deterministic ranking, structured explanations, feedback calibration, refresh dedupe, and a 30-scenario offline evaluation harness.
- MCP agent view with fourteen tools, four resources, three prompts, notification bridge, and durable-inbox recovery.
- Interactive TUI with ranked quests, detail, accept/skip/complete, alerts, web handoff, compact layout, and reconnect.
- Authenticated local web view with quest board, alerts, preferences, and an optional arcade.
- Six games — Snake, 2048, Tetris, Pong, Breakout, and Tic-Tac-Toe — with idempotent pause, versioned snapshots, auto-pause overlay, and explicit Smart Resume.
- `sidequest-mcp init --client` examples for generic MCP clients, Claude Desktop, Cursor, and VS Code.
- Security, accessibility, performance, and acceptance records under `docs/`.

### Changed

- Daemon discovery and locking are per workspace, so daemons for different workspaces can run side by side under one `SIDEQUEST_HOME`.
- Dismissed alerts now count as unresolved until explicitly resolved.
- `set_engagement` accepts an optional `gameId` for the active web game.
- Quest records carry optional template, estimate confidence, stale marker, and dedupe key.

### Deferred

- Real target-client transcripts, axe/screen-reader passes, optional extra games, and `1.0.0` promotion.
