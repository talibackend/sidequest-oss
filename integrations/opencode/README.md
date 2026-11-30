# sideQuest for OpenCode

An [OpenCode](https://opencode.ai) V2 plugin that signals sideQuest from agent
lifecycle events, so the agent does not have to remember to call an MCP tool.

The plugin only reports facts. sideQuest still never edits code, approves a
permission, or resumes a game.

## What it reports

| OpenCode event                         | sideQuest signal    | Effect                                         |
| -------------------------------------- | ------------------- | ---------------------------------------------- |
| `session.hook("prompt")`               | `session-start`     | ensure a wait session, request recommendations |
| `session.execution.started`            | `working`           | mark the agent working                         |
| `tool.hook("execute.before/after")`    | `heartbeat`         | track in-flight files                          |
| `permission.asked`                     | `waiting` + `alert` | pause to `waiting_for_human` and notify        |
| `permission.replied`                   | `working`           | resume the working state                       |
| `session.idle` / `execution.succeeded` | `session-idle`      | refresh recommendations for the wait           |
| `session.deleted`                      | `session-end`       | end the session and expire its quests          |

## Quest announcements

When the agent starts working or goes idle, the plugin reads the current quest
board with `sidequest-mcp quests --json` and posts it into the OpenCode session
as a queued synthetic message, so the engineer sees the quests without opening
another window. The message includes a one-time link to the local web view and
the `sidequest-mcp web` command for a fresh link.

Announcements are deduplicated by quest content and rate-limited to one every
90 seconds per OpenCode session. They never start a model turn or steer a
running agent. Disable the signal wiring with `options.enabled: false`.

Signals are delivered by spawning `sidequest-mcp hook <event>`. The daemon is
auto-started when needed. Calls are fire-and-forget with a 5 second watchdog.

## Install locally

```bash
npm install -g sidequest-mcp
```

Point OpenCode at this directory in `opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "./integrations/opencode",
      "options": { "command": ["sidequest-mcp"] },
    },
  ],
}
```

Or from a published package once you publish it:

```jsonc
{
  "plugins": ["@your-scope/opencode-sidequest"],
}
```

`command` is a prefix; the plugin appends `hook <event> --workspace <dir>
--source opencode`. Use `["node", "/path/to/dist/cli.js"]` when running from a
local checkout without a global install. Set `SIDEQUEST_MCP_BIN` instead if you
prefer an environment variable.

OpenCode V2 can run from a compiled `opencode` executable whose
`process.execPath` is not Node. The plugin therefore never reuses that path to
run `dist/cli.js`; when a local `dist/cli.js` exists it calls `node` from
`PATH`. Set `SIDEQUEST_NODE_BIN` to an absolute Node path if `node` is not on
`PATH`.

## Options

| Option      | Type                 | Default                  |
| ----------- | -------------------- | ------------------------ |
| `enabled`   | `boolean`            | `true`                   |
| `command`   | `string \| string[]` | `sidequest-mcp`          |
| `workspace` | `string`             | `ctx.location.directory` |

## Verify

```bash
sidequest-mcp status
sidequest-mcp tui
```

After a prompt, `status` should show an active session whose `source` is
`opencode`. If it does not, run one signal manually and check stderr:

```bash
echo '{}' | sidequest-mcp hook session-start --workspace "$PWD" --source opencode --strict
```

## Porting to another harness

The generic contract is the CLI, not this plugin. Map your harness events to:

```bash
sidequest-mcp hook <event> --workspace <dir> --source hook
```

with an optional JSON payload on stdin containing `agentTaskId`,
`taskSummary`, `filesInFlight`, `expectedMinutes`, `branch`, `worktree`, or an
`alert` object. Keep `agentTaskId` stable for one agent run so stale end
signals cannot close a newer session.
