import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DaemonClient } from "../daemon/client.js";
import { toTypedError } from "../shared/errors.js";
import type { ViewSnapshot } from "../shared/schema.js";

export const RESOURCE_URIS = {
  session: "sidequest://session/current",
  quests: "sidequest://quests/recommended",
  alerts: "sidequest://alerts/inbox",
  views: "sidequest://views/links",
} as const;

export type ResourceUri = (typeof RESOURCE_URIS)[keyof typeof RESOURCE_URIS];

export const RESOURCE_LIST: readonly ResourceUri[] = [
  RESOURCE_URIS.session,
  RESOURCE_URIS.quests,
  RESOURCE_URIS.alerts,
  RESOURCE_URIS.views,
];

function sessionProjection(snapshot: ViewSnapshot): Record<string, unknown> {
  return {
    seq: snapshot.seq,
    session: snapshot.session,
    wait: snapshot.wait,
    engagement: snapshot.session?.engagement ?? "idle",
    recommendationStatus: snapshot.recommendationStatus,
    health: snapshot.health,
    alertCounts: snapshot.alertCounts,
    arcade: snapshot.arcade,
  };
}

function questProjection(snapshot: ViewSnapshot): Record<string, unknown> {
  return {
    seq: snapshot.seq,
    recommendationStatus: snapshot.recommendationStatus,
    quests: snapshot.quests
      .filter(
        (quest) =>
          quest.status === "recommended" ||
          quest.status === "accepted" ||
          quest.status === "completed",
      )
      .slice(-50)
      .reverse()
      .map((quest) => ({
        id: quest.id,
        title: quest.title,
        summary: quest.summary,
        type: quest.type,
        status: quest.status,
        estimatedMinutes: quest.estimatedMinutes,
        estimateConfidence: quest.estimateConfidence ?? "low",
        conflict: quest.conflict,
        rationale: quest.rationale,
        evidence: quest.evidence.slice(0, 20),
        files: quest.files.slice(0, 20),
        stale: quest.stale ?? false,
        acceptedAt: quest.acceptedAt,
        completedAt: quest.completedAt,
      })),
  };
}

function alertProjection(snapshot: ViewSnapshot): Record<string, unknown> {
  return {
    seq: snapshot.seq,
    counts: snapshot.alertCounts,
    alerts: snapshot.alerts
      .filter((alert) => alert.status !== "resolved")
      .slice(0, 100)
      .map((alert) => ({
        id: alert.id,
        eventId: alert.eventId,
        type: alert.type,
        priority: alert.priority,
        title: alert.title,
        summary: alert.summary.slice(0, 1000),
        status: alert.status,
        createdAt: alert.createdAt,
        actionUrl: alert.actionUrl,
      })),
  };
}

export function registerResources(server: McpServer, client: DaemonClient): void {
  server.registerResource(
    "current-session",
    RESOURCE_URIS.session,
    {
      title: "Current sideQuest session",
      description:
        "Current wait session, derived wait window, engagement, recommendation status, and health.",
      mimeType: "application/json",
    },
    async (uri) => {
      try {
        const snapshot = await client.snapshot();
        return jsonResource(uri.href, sessionProjection(snapshot));
      } catch (error) {
        return errorResource(uri.href, error);
      }
    },
  );

  server.registerResource(
    "recommended-quests",
    RESOURCE_URIS.quests,
    {
      title: "Recommended and accepted quests",
      description: "Ranked quests with rationale, evidence anchors, estimate, and conflict status.",
      mimeType: "application/json",
    },
    async (uri) => {
      try {
        const snapshot = await client.snapshot();
        return jsonResource(uri.href, questProjection(snapshot));
      } catch (error) {
        return errorResource(uri.href, error);
      }
    },
  );

  server.registerResource(
    "alert-inbox",
    RESOURCE_URIS.alerts,
    {
      title: "sideQuest alert inbox",
      description:
        "Durable alert inbox. Dismissed alerts remain listed until resolved; resolution never resumes a game.",
      mimeType: "application/json",
    },
    async (uri) => {
      try {
        const snapshot = await client.snapshot();
        return jsonResource(uri.href, alertProjection(snapshot));
      } catch (error) {
        return errorResource(uri.href, error);
      }
    },
  );

  server.registerResource(
    "view-links",
    RESOURCE_URIS.views,
    {
      title: "sideQuest view links",
      description: "Local commands and non-credentialed URLs for the TUI, web, and arcade views.",
      mimeType: "application/json",
    },
    async (uri) => {
      try {
        const links = await client.links();
        return jsonResource(uri.href, links);
      } catch (error) {
        return errorResource(uri.href, error);
      }
    },
  );
}

function jsonResource(
  uri: string,
  value: unknown,
): {
  contents: Array<{ uri: string; mimeType: string; text: string }>;
} {
  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(value, null, 2),
      },
    ],
  };
}

function errorResource(
  uri: string,
  error: unknown,
): {
  contents: Array<{ uri: string; mimeType: string; text: string }>;
} {
  return jsonResource(uri, { error: toTypedError(error) });
}
