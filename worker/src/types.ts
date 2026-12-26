import type { ColourBroadcaster } from "./durable/ColourBroadcaster";

export type RateLimitBindingName =
  | "RL_AUTH"
  | "RL_COLOUR_READ"
  | "RL_COLOUR_WRITE"
  | "RL_WS_AUTH"
  | "RL_WS_IP";

export type Env = {
  COLOURS_KV: KVNamespace;
  SESSION_KV: KVNamespace;
  BROADCASTER: DurableObjectNamespace<ColourBroadcaster>;
  BROADCASTER_SHARDS?: string;
  JWT_SECRET: string;
  RL_AUTH: RateLimit;
  RL_COLOUR_READ: RateLimit;
  RL_COLOUR_WRITE: RateLimit;
  RL_WS_AUTH: RateLimit;
  RL_WS_IP: RateLimit;
};

export type JwtPayload = {
  sub: string; // dashed UUID
  name: string; // IGN
  iat: number;
  exp: number;
};
