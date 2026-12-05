import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  clearAllCached,
  fetchCached,
  invalidateCached,
  invalidateCachedPrefix,
  mutateCached,
  readCached,
  setCached,
  subscribeCached,
} from "../cache";

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  clearAllCached();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("cache entries", () => {
  it("reads a value until its TTL expires", () => {
    setCached("livechat:agents", ["agent"], 1_000);

    expect(readCached<string[]>("livechat:agents")).toEqual({
      value: ["agent"],
      updatedAt: Date.now(),
      stale: false,
    });

    jest.setSystemTime(Date.now() + 1_001);

    expect(readCached<string[]>("livechat:agents")?.stale).toBe(true);
  });

  it("invalidates one key without touching other keys", () => {
    setCached("livechat:agents", ["agent"], 1_000);
    setCached("livechat:settings", { staleMinutes: 10 }, 1_000);

    invalidateCached("livechat:agents");

    expect(readCached("livechat:agents")).toBeUndefined();
    expect(readCached("livechat:settings")).toBeDefined();
  });

  it("invalidates all keys sharing a prefix", () => {
    setCached("livechat:messages:1", ["one"], 1_000);
    setCached("livechat:messages:2", ["two"], 1_000);
    setCached("livechat:agents", ["agent"], 1_000);

    invalidateCachedPrefix("livechat:messages:");

    expect(readCached("livechat:messages:1")).toBeUndefined();
    expect(readCached("livechat:messages:2")).toBeUndefined();
    expect(readCached("livechat:agents")).toBeDefined();
  });

  it("notifies subscribers when a value changes", () => {
    const listener = jest.fn();
    subscribeCached("livechat:agents", listener);

    mutateCached<string[]>(
      "livechat:agents",
      (current) => [...(current ?? []), "new agent"],
      1_000,
    );

    expect(listener).toHaveBeenCalledTimes(1);
    expect(readCached<string[]>("livechat:agents")?.value).toEqual(["new agent"]);
  });
});

describe("fetchCached", () => {
  it("deduplicates concurrent requests for the same key", async () => {
    let resolveRequest!: (value: string) => void;
    const fetcher = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveRequest = resolve;
        }),
    );

    const first = fetchCached("livechat:agents", fetcher, { ttlMs: 1_000 });
    const second = fetchCached("livechat:agents", fetcher, { ttlMs: 1_000 });

    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveRequest("shared");
    await expect(Promise.all([first, second])).resolves.toEqual(["shared", "shared"]);
  });

  it("returns fresh cached data without calling the fetcher", async () => {
    setCached("livechat:agents", "cached", 1_000);
    const fetcher = jest.fn(async () => "network");

    await expect(fetchCached("livechat:agents", fetcher, { ttlMs: 1_000 })).resolves.toBe(
      "cached",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("forces a fetch when requested", async () => {
    setCached("livechat:agents", "cached", 1_000);

    await expect(
      fetchCached("livechat:agents", async () => "network", { ttlMs: 1_000, force: true }),
    ).resolves.toBe("network");

    expect(readCached("livechat:agents")?.value).toBe("network");
  });

  it("does not let a request that started before clear repopulate the cache", async () => {
    let resolveRequest!: (value: string) => void;
    const request = fetchCached(
      "livechat:agents",
      () =>
        new Promise<string>((resolve) => {
          resolveRequest = resolve;
        }),
      { ttlMs: 1_000 },
    );

    clearAllCached();
    resolveRequest("late");

    await expect(request).resolves.toBe("late");
    expect(readCached("livechat:agents")).toBeUndefined();
  });
});
