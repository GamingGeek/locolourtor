import { DurableObject } from "cloudflare:workers";
import { recordWsMessagePenalty } from "../middleware/rateLimit";
import type { Env } from "../types";

type WsAttachment = {
  identityKey: string;
  ip: string;
};

export class ColourBroadcaster extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      const ip = request.headers.get("X-WS-Client-IP")?.trim() ?? "";
      const identityKey =
        request.headers.get("X-WS-Identity-Key")?.trim() ?? "";

      if (!ip || !identityKey) {
        return new Response("Missing client identity", { status: 400 });
      }

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ identityKey, ip } satisfies WsAttachment);

      return new Response(null, {
        status: 101,
        webSocket: client,
      });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      const body = (await request.json()) as {
        uuid: string;
        colour: string | null;
      };
      const payload = JSON.stringify({
        type: "colour_update",
        uuid: body.uuid,
        colour: body.colour,
      });

      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(payload);
        } catch {
          // ignore, possibly dead connection
        }
      }

      return new Response(
        JSON.stringify({
          ok: true,
          recipients: this.ctx.getWebSockets().length,
        }),
        {
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(
    ws: WebSocket,
    _message: string | ArrayBuffer,
  ): Promise<void> {
    const attachment = ws.deserializeAttachment() as WsAttachment | null;
    try {
      ws.close(1008, "Incoming messages are not accepted");
    } catch {}

    if (!attachment?.identityKey) {
      console.warn(
        "Closed WebSocket on unsolicited message without identity attachment",
      );
      return;
    }

    await recordWsMessagePenalty(this.env.SESSION_KV, attachment.identityKey);
    if (attachment.ip && attachment.identityKey !== `ip:${attachment.ip}`) {
      await recordWsMessagePenalty(
        this.env.SESSION_KV,
        `ip:${attachment.ip}`,
      );
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    try {
      ws.close(code, "Closed");
    } catch {}
  }
}
