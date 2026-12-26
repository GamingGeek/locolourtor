import type { Env } from "../types";

export const DEFAULT_BROADCASTER_SHARDS = 16;

export function getBroadcasterShardCount(
  env: Pick<Env, "BROADCASTER_SHARDS">,
): number {
  const raw = env.BROADCASTER_SHARDS;
  if (!raw) return DEFAULT_BROADCASTER_SHARDS;

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_BROADCASTER_SHARDS;
  }

  return parsed;
}

export function getBroadcasterShardName(shardIndex: number): string {
  return `global-${shardIndex}`;
}

export function pickBroadcasterShardName(
  env: Pick<Env, "BROADCASTER_SHARDS">,
  random: () => number = Math.random,
): string {
  const count = getBroadcasterShardCount(env);
  const index = Math.min(Math.floor(random() * count), count - 1);
  return getBroadcasterShardName(Math.max(0, index));
}

export async function broadcastColourUpdate(
  env: Pick<Env, "BROADCASTER" | "BROADCASTER_SHARDS">,
  payload: { uuid: string; colour: string | null },
): Promise<void> {
  const count = getBroadcasterShardCount(env);
  const body = JSON.stringify(payload);

  const results = await Promise.allSettled(
    Array.from({ length: count }, (_, i) => {
      const shardName = getBroadcasterShardName(i);
      const id = env.BROADCASTER.idFromName(shardName);
      const broadcaster = env.BROADCASTER.get(id);
      return broadcaster.fetch("http://internal/broadcast", {
        method: "POST",
        body,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );

  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result.status === "rejected") {
      console.error(
        `Failed to broadcast colour update to shard ${getBroadcasterShardName(i)}:`,
        result.reason,
      );
    }
  }
}
