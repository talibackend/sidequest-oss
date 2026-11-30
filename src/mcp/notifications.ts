import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DaemonClient, DaemonEvent } from "../daemon/client.js";
import type { Alert, ViewSnapshot } from "../shared/schema.js";
import { RESOURCE_LIST } from "./resources.js";

export interface NotificationBridge {
  stop(): void;
}

/**
 * Bridges daemon snapshots to MCP resource updates and human-readable logging
 * notifications. The durable inbox remains the source of truth; a client that
 * ignores notifications can always recover the same items via tools/resources.
 */
export function startNotificationBridge(
  server: McpServer,
  client: DaemonClient,
): NotificationBridge {
  const controller = new AbortController();
  let lastSeq = -1;
  let lastRecommendationStatus: ViewSnapshot["recommendationStatus"] | null = null;
  const seenAlerts = new Set<string>();
  let stopped = false;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    controller.abort();
  };

  const send = (promise: Promise<void>): void => {
    void promise.catch(() => {
      // A client without notification support must not break the bridge.
    });
  };

  const onSnapshot = (snapshot: ViewSnapshot): void => {
    if (snapshot.seq === lastSeq) return;
    if (lastSeq === -1) {
      // Seed from the initial snapshot without emitting notifications; the
      // client asked for tools/resources at connect time, not a burst of
      // updates for state that existed before it connected.
      lastSeq = snapshot.seq;
      lastRecommendationStatus = snapshot.recommendationStatus;
      for (const alert of snapshot.alerts) seenAlerts.add(alert.eventId);
      return;
    }
    lastSeq = snapshot.seq;

    if (snapshot.preferences.quietMode) {
      lastRecommendationStatus = snapshot.recommendationStatus;
      return;
    }

    for (const uri of RESOURCE_LIST) {
      if (server.isConnected()) {
        send(server.server.sendResourceUpdated({ uri }));
      }
    }

    if (
      snapshot.recommendationStatus === "ready" &&
      lastRecommendationStatus !== "ready" &&
      snapshot.quests.some((quest) => quest.status === "recommended")
    ) {
      send(
        server.sendLoggingMessage({
          level: "info",
          logger: "sidequest.recommendations",
          data: {
            kind: "recommendations_ready",
            seq: snapshot.seq,
            count: snapshot.quests.filter((quest) => quest.status === "recommended").length,
          },
        }),
      );
    }
    lastRecommendationStatus = snapshot.recommendationStatus;

    const actionable = snapshot.alerts.filter(
      (alert) => alert.status !== "resolved" && alert.status !== "dismissed",
    );
    for (const alert of actionable) {
      if (seenAlerts.has(alert.eventId)) continue;
      seenAlerts.add(alert.eventId);
      if (snapshot.preferences.notificationCadence === "summary" && alert.priority !== "critical") {
        continue;
      }
      send(
        server.sendLoggingMessage({
          level: alert.priority === "critical" ? "warning" : "info",
          logger: "sidequest.alerts",
          data: alertNotification(alert),
        }),
      );
    }
  };

  const connect = async (): Promise<void> => {
    while (!stopped && !controller.signal.aborted) {
      try {
        await client.subscribe((event: DaemonEvent) => {
          if (event.event === "snapshot") onSnapshot(event.data);
        }, controller.signal);
      } catch {
        // The daemon may be restarting; retry below instead of going silent.
      }
      if (stopped || controller.signal.aborted) return;
      await new Promise<void>((resolvePromise) => {
        setTimeout(resolvePromise, 1000).unref();
      });
    }
  };
  void connect();

  return { stop };
}

function alertNotification(alert: Alert): Record<string, unknown> {
  return {
    kind: "agent_alert",
    alertId: alert.id,
    eventId: alert.eventId,
    type: alert.type,
    priority: alert.priority,
    title: alert.title,
    summary: alert.summary.slice(0, 500),
    createdAt: alert.createdAt,
    ...(alert.actionUrl ? { actionUrl: alert.actionUrl } : {}),
  };
}
