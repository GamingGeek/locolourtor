import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import {
  broadcastColourUpdate,
  DEFAULT_BROADCASTER_SHARDS,
  getBroadcasterShardCount,
  pickBroadcasterShardName,
} from "./sharding";

describe("broadcaster sharding", () => {
  it("parses BROADCASTER_SHARDS with fallback to default", () => {
    expect(getBroadcasterShardCount({})).toBe(DEFAULT_BROADCASTER_SHARDS);
    expect(getBroadcasterShardCount({ BROADCASTER_SHARDS: "8" })).toBe(8);
    expect(getBroadcasterShardCount({ BROADCASTER_SHARDS: "0" })).toBe(
      DEFAULT_BROADCASTER_SHARDS,
    );
    expect(getBroadcasterShardCount({ BROADCASTER_SHARDS: "invalid" })).toBe(
      DEFAULT_BROADCASTER_SHARDS,
    );
    expect(getBroadcasterShardCount({ BROADCASTER_SHARDS: "200" })).toBe(200);
  });

  it("picks shard names within configured bounds", () => {
    expect(pickBroadcasterShardName({ BROADCASTER_SHARDS: "16" }, () => 0)).toBe(
      "global-0",
    );
    expect(
      pickBroadcasterShardName({ BROADCASTER_SHARDS: "16" }, () => 0.9999),
    ).toBe("global-15");
    expect(
      pickBroadcasterShardName({ BROADCASTER_SHARDS: "4" }, () => 0.5),
    ).toBe("global-2");
  });

  it("fans out broadcasts to every shard and tolerates individual shard errors", async () => {
    const calledShards: string[] = [];
    const bodies: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const broadcasterNamespace = {
      idFromName: (name: string) => name as unknown as DurableObjectId,
      get: (id: DurableObjectId) => ({
        fetch: async (_url: string, init?: RequestInit) => {
          const shard = String(id);
          calledShards.push(shard);
          bodies.push(String(init?.body ?? ""));
          if (shard === "global-2") {
            throw new Error("Simulated shard error");
          }
          return new Response(JSON.stringify({ ok: true }));
        },
      }),
    } as unknown as Env["BROADCASTER"];

    await broadcastColourUpdate(
      {
        BROADCASTER: broadcasterNamespace,
        BROADCASTER_SHARDS: "4",
      },
      { uuid: "00000000-0000-0000-0000-000000000001", colour: "#ff00aa" },
    );

    expect(calledShards).toEqual([
      "global-0",
      "global-1",
      "global-2",
      "global-3",
    ]);
    expect(bodies).toEqual(
      Array(4).fill(
        JSON.stringify({
          uuid: "00000000-0000-0000-0000-000000000001",
          colour: "#ff00aa",
        }),
      ),
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });
});
