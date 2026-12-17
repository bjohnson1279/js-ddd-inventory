import { IncomingMessage } from "http";
import { WebSocket, WebSocketServer } from "ws";
import { Logger } from "../../infrastructure/logging/logger";
import { verifyTenantToken } from "../http/middleware/tenantToken";

// Store active connections: tenantId -> Set of WebSockets
const tenantClients = new Map<string, Set<WebSocket>>();

export class WebSocketManager {
  private static wss: WebSocketServer | null = null;

  static init(server: any) {
    this.wss = new WebSocketServer({ server });

    this.wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      // The tenant comes from a signed access token, passed as ?token=<jwt> or an
      // Authorization: Bearer header. A tenantId query parameter is not trusted.
      const tenantId = WebSocketManager.authenticate(req);
      if (!tenantId) {
        ws.close(1008, "Unauthorized");
        return;
      }

      if (!tenantClients.has(tenantId)) {
        tenantClients.set(tenantId, new Set());
      }
      tenantClients.get(tenantId)!.add(ws);

      ws.on("message", (message: string) => {
        try {
          const parsed = JSON.parse(message);
          if (parsed.type === "subscribe") {
            if (parsed.tenantId && parsed.tenantId !== tenantId) {
              ws.send(JSON.stringify({ type: "error", error: "Tenant ID mismatch" }));
              return;
            }
            ws.send(JSON.stringify({ type: "subscribed", tenantId }));
          }
        } catch (e) {
          // Ignore non-JSON messages
        }
      });

      ws.on("close", () => {
        tenantClients.get(tenantId)?.delete(ws);
      });

      ws.on("error", () => {
        tenantClients.get(tenantId)?.delete(ws);
      });
    });

    Logger.info({ context: "WebSocketManager", message: "WebSocket Server initialized and attached to HTTP server." });
    return this.wss;
  }

  /** Returns the authenticated tenant for an upgrade request, or undefined. */
  static authenticate(req: IncomingMessage): string | undefined {
    const url = new URL(req.url || "", `http://${req.headers.host || "localhost"}`);
    const header = req.headers.authorization;
    const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.substring(7) : undefined;
    const verified = verifyTenantToken(bearer || url.searchParams.get("token"));
    return verified.kind === "ok" ? verified.tenantId : undefined;
  }

  static broadcastToTenant(tenantId: string, payload: any) {
    const clients = tenantClients.get(tenantId);
    if (clients) {
      const message = JSON.stringify(payload);
      for (const client of clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(message);
        }
      }
    }
  }
}
