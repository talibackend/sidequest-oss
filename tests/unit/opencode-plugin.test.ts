import { describe, expect, it } from "vitest";
import {
  commandPrefix,
  formatQuestAnnouncement,
  runtimeCommand,
} from "../../integrations/opencode/index.js";

describe("OpenCode plugin command resolution", () => {
  it("reuses process.execPath when it is a Node runtime", () => {
    expect(runtimeCommand("/usr/local/bin/node")).toEqual(["/usr/local/bin/node"]);
    expect(runtimeCommand("C:\\Program Files\\nodejs\\node.exe")).toEqual([
      "C:\\Program Files\\nodejs\\node.exe",
    ]);
  });

  it("does not spawn the compiled OpenCode binary as if it were Node", () => {
    // OpenCode V2 runs under a compiled `opencode` executable; execPath points
    // at OpenCode, not Node. Reusing it made every hook fail with "help
    // requested" because OpenCode parsed the hook arguments as its own CLI.
    expect(runtimeCommand("/usr/local/bin/opencode", {})).toEqual(["node"]);
  });

  it("honours SIDEQUEST_NODE_BIN when the runtime is not Node", () => {
    expect(
      runtimeCommand("/usr/local/bin/opencode", { SIDEQUEST_NODE_BIN: "/opt/node/bin/node" }),
    ).toEqual(["/opt/node/bin/node"]);
  });

  it("prefers an explicit plugin command over auto-detection", () => {
    expect(commandPrefix({ command: ["npx", "-y", "sidequest-mcp"] })).toEqual([
      "npx",
      "-y",
      "sidequest-mcp",
    ]);
    expect(commandPrefix({ command: "sidequest-mcp" })).toEqual(["sidequest-mcp"]);
  });
});

describe("OpenCode plugin quest announcement", () => {
  it("lists quests and the one-time web link", () => {
    const text = formatQuestAnnouncement({
      quests: [
        {
          id: "quest_1",
          title: "Review hotspot: src/shared/schema.ts",
          summary: "Review a high-centrality file.",
          type: "review",
          estimatedMinutes: 7,
        },
        {
          id: "quest_2",
          title: "Add a regression test",
          summary: "Cover the edge case.",
          type: "test",
          estimatedMinutes: 12,
        },
      ],
      web: {
        url: "http://127.0.0.1:1234/auth?token=abc",
        expiresAt: "2026-11-30T13:40:00.000Z",
        command: "sidequest-mcp web",
      },
    });

    expect(text).toContain("sideQuest found 2 quests");
    expect(text).toContain("[review] Review hotspot: src/shared/schema.ts (~7 min)");
    expect(text).toContain("[test] Add a regression test (~12 min)");
    expect(text).toContain("http://127.0.0.1:1234/auth?token=abc");
    expect(text).toContain("sidequest-mcp web");
  });

  it("still points at the web command when no link was minted", () => {
    const text = formatQuestAnnouncement({
      quests: [
        {
          id: "quest_1",
          title: "Review a module",
          summary: "Review it.",
          type: "review",
          estimatedMinutes: 5,
        },
      ],
    });

    expect(text).toContain("Run `sidequest-mcp web`");
  });
});
