import { Hono } from "hono";
import { sign } from "hono/jwt";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {},
}));

import app from "../index";
import type { Env } from "../types";
import {
  getWsPenaltyRemainingSec,
  rateLimiter,
  recordWsMessagePenalty,
} from "./rateLimit";

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

function createMemoryRateLimiter(limit: number): RateLimit {
  const counts = new Map<string, number>();
  return {
    limit: async ({ key }: { key: string }) => {
      const current = counts.get(key) ?? 0;
      if (current >= limit) {
        return { success: false };
      }
      counts.set(key, current + 1);
      return { success: true };
    },
  };
}

describe("rateLimit middleware and WS throttling", () => {
  it("returns 429 with `code: 429` when limit is exceeded", async () => {
    const testApp = new Hono<{ Bindings: Env }>();
    testApp.get(
      "/test",
      rateLimiter({ binding: "RL_AUTH", windowSec: 60 }),
      (c) => c.json({ ok: true }),
    );

    const env = { RL_AUTH: createMemoryRateLimiter(1) } as Env;
    const req1 = new Request("http://localhost/test", {
      headers: { "CF-Connecting-IP": "1.2.3.4" },
    });
    const res1 = await testApp.fetch(req1, env);
    expect(res1.status).toBe(200);

    const req2 = new Request("http://localhost/test", {
      headers: { "CF-Connecting-IP": "1.2.3.4" },
    });
    const res2 = await testApp.fetch(req2, env);
    expect(res2.status).toBe(429);
    expect(res2.headers.get("Retry-After")).toBe("60");
    expect(await res2.json()).toEqual({
      success: false,
      error: "Too many requests, calm down!",
      code: 429,
    });
  });

  it("escalates WS message penalty cooldowns", async () => {
    const kv = createMemoryKv();
    expect(await getWsPenaltyRemainingSec(kv, "ip:1.2.3.4")).toBe(0);

    expect(await recordWsMessagePenalty(kv, "ip:1.2.3.4")).toBe(60);
    expect(await getWsPenaltyRemainingSec(kv, "ip:1.2.3.4")).toBeGreaterThan(0);

    expect(await recordWsMessagePenalty(kv, "ip:1.2.3.4")).toBe(300);
    expect(await recordWsMessagePenalty(kv, "ip:1.2.3.4")).toBe(900);
    expect(await recordWsMessagePenalty(kv, "ip:1.2.3.4")).toBe(3600);
    expect(await recordWsMessagePenalty(kv, "ip:1.2.3.4")).toBe(3600);
  });

  it("applies stricter IP rate limits vs lenient JWT sub limits on /ws", async () => {
    const kv = createMemoryKv();
    const env = {
      SESSION_KV: kv,
      JWT_SECRET: "test-secret",
      RL_WS_IP: createMemoryRateLimiter(5),
      RL_WS_AUTH: createMemoryRateLimiter(15),
    } as Env;

    // Unauthenticated IP: 5 allowed (returns 426 because no Upgrade header), 6th is 429
    for (let i = 0; i < 5; i++) {
      const res = await app.fetch(
        new Request("http://localhost/ws", {
          headers: { "CF-Connecting-IP": "10.0.0.1" },
        }),
        env,
      );
      expect(res.status).toBe(426);
    }
    const blockedIp = await app.fetch(
      new Request("http://localhost/ws", {
        headers: { "CF-Connecting-IP": "10.0.0.1" },
      }),
      env,
    );
    expect(blockedIp.status).toBe(429);

    // Authenticated JWT: 15 allowed on the same IP, 16th is 429
    const token = await sign(
      {
        sub: "00000000-0000-0000-0000-000000000001",
        name: "TestPlayer",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      "test-secret",
      "HS256",
    );

    for (let i = 0; i < 15; i++) {
      const res = await app.fetch(
        new Request("http://localhost/ws", {
          headers: {
            "CF-Connecting-IP": "10.0.0.1",
            Authorization: `Bearer ${token}`,
          },
        }),
        env,
      );
      expect(res.status).toBe(426);
    }
    const blockedAuth = await app.fetch(
      new Request("http://localhost/ws", {
        headers: {
          "CF-Connecting-IP": "10.0.0.1",
          Authorization: `Bearer ${token}`,
        },
      }),
      env,
    );
    expect(blockedAuth.status).toBe(429);
  });

  it("blocks penalized identities on /ws with Retry-After", async () => {
    const kv = createMemoryKv();
    const env = {
      SESSION_KV: kv,
      JWT_SECRET: "test-secret",
      RL_WS_IP: createMemoryRateLimiter(5),
      RL_WS_AUTH: createMemoryRateLimiter(15),
    } as Env;

    await recordWsMessagePenalty(kv, "ip:10.0.0.2");

    const res = await app.fetch(
      new Request("http://localhost/ws", {
        headers: { "CF-Connecting-IP": "10.0.0.2" },
      }),
      env,
    );
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});
