import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const PROMPT_NAMES = [
  "what-should-i-do-while-agent-works",
  "review-my-sidequests",
  "triage-sidequest-alerts",
] as const;

const WHAT_SHOULD_I_DO = `The agent is working and the engineer has wait time.
1. Call sidequest_get_status.
2. If there is no active wait session, ask whether to start one with sidequest_start_wait.
3. Otherwise call sidequest_recommend_quests.
4. Present at most three options with title, estimate, conflict status, and one-line rationale.
5. Offer the arcade or a break as equally valid choices.
Do not pressure the engineer to accept work. Never edit code, run commands, or approve agent requests.`;

const REVIEW_SIDEQUESTS = `Review the current sideQuest state without changing it.
1. Call sidequest_get_status and read sidequest://quests/recommended.
2. Summarize recommended, accepted, skipped, and completed quests.
3. Point out stale or degraded recommendations and any read-only overlap warnings.
4. Do not accept, skip, or complete anything unless the engineer explicitly asks.`;

const TRIAGE_ALERTS = `Triage the sideQuest alert inbox.
1. Call sidequest_list_alerts.
2. Group alerts by unresolved, dismissed, and resolved; lead with critical and attention items.
3. For each unresolved alert, state what the agent needs and whether review is safe.
4. Dismissal is presentation only. Resolve only after the engineer confirms the underlying request is handled.
5. Never resume a game automatically and never approve an agent request on the engineer's behalf.`;

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "what-should-i-do-while-agent-works",
    {
      title: "What should I do while the agent works?",
      description:
        "Find a small, safe, useful quest for the current wait window, or choose a deliberate break.",
    },
    async () => ({
      messages: [
        {
          role: "user" as const,
          content: { type: "text" as const, text: WHAT_SHOULD_I_DO },
        },
      ],
    }),
  );

  server.registerPrompt(
    "review-my-sidequests",
    {
      title: "Review my sideQuest state",
      description:
        "Summarize the current session, quests, and recommendation health without mutating it.",
    },
    async () => ({
      messages: [
        {
          role: "user" as const,
          content: { type: "text" as const, text: REVIEW_SIDEQUESTS },
        },
      ],
    }),
  );

  server.registerPrompt(
    "triage-sidequest-alerts",
    {
      title: "Triage sideQuest alerts",
      description: "Review the durable alert inbox and distinguish dismissal from resolution.",
    },
    async () => ({
      messages: [
        {
          role: "user" as const,
          content: { type: "text" as const, text: TRIAGE_ALERTS },
        },
      ],
    }),
  );
}
