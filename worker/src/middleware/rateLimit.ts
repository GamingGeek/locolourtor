import type { MiddlewareHandler } from "hono";
import type { Env, JwtPayload, RateLimitBindingName } from "../types";

export type RateLimitOptions = {
  binding: RateLimitBindingName;
  windowSec?: number;
  keyPrefix?: string;
  keyGenerator?: (c: any) => string;
};

export const rateLimiter = (
  options: RateLimitOptions,
): MiddlewareHandler<{
  Bindings: Env;
  Variables: { jwtPayload?: JwtPayload };
}> => {
  const {
    binding,
    windowSec = 60,
    keyPrefix,
    keyGenerator = (c) => c.req.header("CF-Connecting-IP") ?? "unknown_ip",
  } = options;

  return async (c, next) => {
    const limiter = c.env[binding];
    if (!limiter) return next();

    const identifier = keyGenerator(c);
    const key = keyPrefix ? `${keyPrefix}:${identifier}` : identifier;

    const { success } = await limiter.limit({ key });

    if (!success) {
      c.header("Retry-After", windowSec.toString());
      return c.json(
        { success: false, error: "Too many requests, calm down!", code: 429 },
        429,
      );
    }

    return next();
  };
};

const WS_PENALTY_PREFIX = "rl:ws_penalty";
const WS_PENALTY_COOLDOWNS_SEC = [60, 300, 900, 3600] as const;
const WS_PENALTY_STATE_TTL_SEC = 3600;

type WsPenaltyState = {
  strikes: number;
  blockedUntil: number;
};

export async function getWsPenaltyRemainingSec(
  kv: KVNamespace | undefined,
  identityKey: string,
): Promise<number> {
  if (!kv) return 0;

  const raw = await kv.get(`${WS_PENALTY_PREFIX}:${identityKey}`);
  if (!raw) return 0;

  try {
    const state = JSON.parse(raw) as Partial<WsPenaltyState>;
    if (typeof state.blockedUntil !== "number") return 0;
    const remainingMs = state.blockedUntil - Date.now();
    return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
  } catch {
    return 0;
  }
}

export async function recordWsMessagePenalty(
  kv: KVNamespace | undefined,
  identityKey: string,
): Promise<number> {
  if (!kv) return 0;

  const key = `${WS_PENALTY_PREFIX}:${identityKey}`;
  let strikes = 0;

  const raw = await kv.get(key);
  if (raw) {
    try {
      const prev = JSON.parse(raw) as Partial<WsPenaltyState>;
      if (typeof prev.strikes === "number" && prev.strikes > 0) {
        strikes = prev.strikes;
      }
    } catch {
      strikes = 0;
    }
  }

  strikes += 1;
  const cooldownSec =
    WS_PENALTY_COOLDOWNS_SEC[
      Math.min(strikes - 1, WS_PENALTY_COOLDOWNS_SEC.length - 1)
    ];
  const state: WsPenaltyState = {
    strikes,
    blockedUntil: Date.now() + cooldownSec * 1000,
  };

  await kv.put(key, JSON.stringify(state), {
    expirationTtl: WS_PENALTY_STATE_TTL_SEC,
  });

  return cooldownSec;
}
