import type { ServerResponse } from "node:http";

interface SseClient {
  id: number;
  response: ServerResponse;
}

/**
 * Minimal SSE hub. Sends a full snapshot on connect; clients that fall too far
 * behind receive another full snapshot rather than a partial replay.
 */
export class EventHub {
  private clients = new Map<number, SseClient>();
  private nextId = 1;
  private heartbeat: NodeJS.Timeout | undefined;

  constructor(private readonly heartbeatMs = 15_000) {
    this.heartbeat = setInterval(() => this.ping(), this.heartbeatMs);
    this.heartbeat.unref();
  }

  get size(): number {
    return this.clients.size;
  }

  add(response: ServerResponse, initialSnapshot: unknown): number {
    const id = this.nextId++;
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write("retry: 1500\n\n");
    this.write(response, "snapshot", initialSnapshot);
    this.clients.set(id, { id, response });
    response.on("close", () => {
      this.clients.delete(id);
    });
    return id;
  }

  broadcast(event: string, data: unknown): void {
    for (const client of this.clients.values()) {
      this.write(client.response, event, data);
    }
  }

  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    for (const client of this.clients.values()) {
      try {
        client.response.end();
      } catch {
        // Client already gone.
      }
    }
    this.clients.clear();
  }

  private write(response: ServerResponse, event: string, data: unknown): void {
    try {
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // Response closed; the close handler removes it.
    }
  }

  private ping(): void {
    for (const client of this.clients.values()) {
      try {
        client.response.write(": ping\n\n");
      } catch {
        // Ignore; close handler cleans up.
      }
    }
  }
}
