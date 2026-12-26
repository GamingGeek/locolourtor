import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { verify } from "hono/jwt";
import { ColourBroadcaster } from "./durable/ColourBroadcaster";
import { pickBroadcasterShardName } from "./lib/sharding";
import {
  getWsPenaltyRemainingSec,
  rateLimiter,
} from "./middleware/rateLimit";
import { authRouter } from "./routes/auth";
import { colourRouter } from "./routes/colours";
import type { Env, JwtPayload } from "./types";

export { ColourBroadcaster };

const app = new Hono<{
  Bindings: Env;
  Variables: {
    jwtPayload?: JwtPayload;
    wsIdentityKey?: string;
    wsClientIp?: string;
    wsAuthenticated?: boolean;
  };
}>();

const wsAuthRateLimiter = rateLimiter({
  binding: "RL_WS_AUTH",
  windowSec: 60,
  keyPrefix: "ws_auth",
  keyGenerator: (c) => c.get("jwtPayload")?.sub ?? "unknown_sub",
});

const wsIpRateLimiter = rateLimiter({
  binding: "RL_WS_IP",
  windowSec: 60,
  keyPrefix: "ws_ip",
  keyGenerator: (c) => c.get("wsClientIp") ?? "unknown_ip",
});

app.get("/", (c) => c.json({ success: true, service: "locolourtor" }));

app.get(
  "/ws",
  async (c, next) => {
    const ip = c.req.header("CF-Connecting-IP") ?? "unknown_ip";
    c.set("wsClientIp", ip);

    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token.length > 0) {
        try {
          const payload = (await verify(
            token,
            c.env.JWT_SECRET,
            "HS256",
          )) as unknown as JwtPayload;
          if (typeof payload?.sub === "string" && payload.sub.length > 0) {
            c.set("jwtPayload", payload);
            c.set("wsAuthenticated", true);
            c.set("wsIdentityKey", `sub:${payload.sub}`);
          }
        } catch {
          // Invalid or expired token — fall back to IP-based limiting
        }
      }
    }

    if (!c.get("wsIdentityKey")) {
      c.set("wsAuthenticated", false);
      c.set("wsIdentityKey", `ip:${ip}`);
    }

    const identityKey = c.get("wsIdentityKey")!;
    const retryAfterSec = await getWsPenaltyRemainingSec(
      c.env.SESSION_KV,
      identityKey,
    );
    if (retryAfterSec > 0) {
      c.header("Retry-After", retryAfterSec.toString());
      return c.json(
        {
          success: false,
          error: "WebSocket connections temporarily throttled.",
          code: 429,
        },
        429,
      );
    }

    return c.get("wsAuthenticated")
      ? wsAuthRateLimiter(c, next)
      : wsIpRateLimiter(c, next);
  },
  async (c) => {
    if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
      return c.json(
        { success: false, error: "Expected WebSocket upgrade", code: 426 },
        426,
      );
    }

    const headers = new Headers(c.req.raw.headers);
    headers.set("X-WS-Identity-Key", c.get("wsIdentityKey")!);
    headers.set("X-WS-Client-IP", c.get("wsClientIp")!);

    const forwardedRequest = new Request(c.req.raw, { headers });
    const shardName = pickBroadcasterShardName(c.env);
    const id = c.env.BROADCASTER.idFromName(shardName);
    const broadcaster = c.env.BROADCASTER.get(id);
    return broadcaster.fetch(forwardedRequest);
  },
);

app.route("/auth", authRouter);
app.route("/", colourRouter);

app.notFound((c) =>
  c.json({ success: false, error: "Not found", code: 404 }, 404),
);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json(
      { success: false, error: err.message, code: err.status },
      err.status,
    );
  }
  console.error("Unhandled error:", err);
  return c.json(
    { success: false, error: "Internal server error", code: 500 },
    500,
  );
});

export default app;
