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

  it("stops notifying a listener after unsubscribe", () => {
    const listener = jest.fn();
    const unsubscribe = subscribeCached("livechat:agents", listener);

    setCached("livechat:agents", "first", 1_000);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    setCached("livechat:agents", "second", 1_000);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("evicts the oldest written entry when capacity is exceeded", () => {
    for (let index = 0; index < 65; index += 1) {
      setCached(`key:${index}`, index, 1_000);
    }

    expect(readCached("key:0")).toBeUndefined();
    expect(readCached("key:1")?.value).toBe(1);
    expect(readCached("key:64")?.value).toBe(64);
  });

  it("refreshes recency when an existing key is updated", () => {
    for (let index = 0; index < 64; index += 1) {
      setCached(`key:${index}`, index, 1_000);
    }

    setCached("key:0", "updated", 1_000);
    setCached("key:64", 64, 1_000);

    expect(readCached("key:0")?.value).toBe("updated");
    expect(readCached("key:1")).toBeUndefined();
    expect(readCached("key:64")?.value).toBe(64);
  });

  it("allows an evicted key to be written and fetched again", async () => {
    for (let index = 0; index < 65; index += 1) {
      setCached(`key:${index}`, index, 1_000);
    }

    expect(readCached("key:0")).toBeUndefined();

    setCached("key:0", "rewritten", 1_000);
    expect(readCached("key:0")?.value).toBe("rewritten");

    const fetcher = jest.fn(async () => "refetched");
    await expect(fetchCached("key:0", fetcher, { ttlMs: 1_000, force: true })).resolves.toBe(
      "refetched",
    );
    expect(readCached("key:0")?.value).toBe("refetched");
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

  it("keeps a local write made during an in-flight fetch", async () => {
    let resolveRequest!: (value: string) => void;
    const request = fetchCached(
      "livechat:agents",
      () =>
        new Promise<string>((resolve) => {
          resolveRequest = resolve;
        }),
      { ttlMs: 1_000 },
    );

    setCached("livechat:agents", "local", 1_000);
    resolveRequest("network");

    await expect(request).resolves.toBe("network");
    expect(readCached("livechat:agents")?.value).toBe("local");
  });

  it("suppresses an in-flight write after invalidation and allows a new fetch", async () => {
    let resolveFirst!: (value: string) => void;
    const firstRequest = fetchCached(
      "livechat:agents",
      () =>
        new Promise<string>((resolve) => {
          resolveFirst = resolve;
        }),
      { ttlMs: 1_000 },
    );

    invalidateCached("livechat:agents");
    resolveFirst("stale");

    await expect(firstRequest).resolves.toBe("stale");
    expect(readCached("livechat:agents")).toBeUndefined();

    const fetcher = jest.fn(async () => "fresh");
    await expect(fetchCached("livechat:agents", fetcher, { ttlMs: 1_000 })).resolves.toBe(
      "fresh",
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(readCached("livechat:agents")?.value).toBe("fresh");
  });

  it("refetches a stale cached entry", async () => {
    setCached("livechat:agents", "old", 1_000);
    jest.setSystemTime(Date.now() + 1_001);

    const fetcher = jest.fn(async () => "new");

    await expect(fetchCached("livechat:agents", fetcher, { ttlMs: 1_000 })).resolves.toBe(
      "new",
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(readCached("livechat:agents")?.value).toBe("new");
  });

  it("caches nothing when the fetcher rejects and retries on the next fetch", async () => {
    const failing = jest.fn(async () => {
      throw new Error("network");
    });

    await expect(fetchCached("livechat:agents", failing, { ttlMs: 1_000 })).rejects.toThrow(
      "network",
    );
    expect(readCached("livechat:agents")).toBeUndefined();

    const retry = jest.fn(async () => "recovered");

    await expect(fetchCached("livechat:agents", retry, { ttlMs: 1_000 })).resolves.toBe(
      "recovered",
    );

    expect(retry).toHaveBeenCalledTimes(1);
    expect(readCached("livechat:agents")?.value).toBe("recovered");
  });
});
