# LiveChat Performance and Caching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make LiveChat screens render cached content immediately, reduce foreground network work, deduplicate auth/push registration, show replies optimistically, and lighten list rendering without changing backend contracts.

**Architecture:** Add one memory-only cache with TTL entries, keyed single-flight fetches, subscriptions, and invalidation. Use a cache-first React hook for settings/agents/account and a poller with exponential backoff plus `AppState` foreground gating. Keep LiveChat's existing behavior while replacing its aggressive intervals, restoring cached conversations/messages, and applying optimistic replies.

**Tech Stack:** Expo SDK 58, React Native 0.88, React 19, TypeScript 6, Jest 30, `jest-expo`, axios, no new dependencies.

---

## File Structure

Create:

- `src/lib/data/cache.ts` - memory-only cache, TTL reads, single-flight fetches, mutations, invalidation, subscriptions.
- `src/lib/data/cacheKeys.ts` - shared cache keys and TTL constants.
- `src/lib/data/cachedResource.ts` - pure state/reducer logic for cache-first resources.
- `src/lib/data/useCachedResource.ts` - React adapter over cache + pure state.
- `src/lib/data/polling.ts` - pure backoff polling loop.
- `src/lib/data/usePolling.ts` - React `AppState`-aware polling hook.
- `src/lib/livechat/auth.ts` - shared single-flight auth check.
- `src/lib/livechat/replyOptimistic.ts` - pure optimistic message list helpers.
- `src/lib/data/__tests__/cache.test.ts`
- `src/lib/data/__tests__/cachedResource.test.ts`
- `src/lib/data/__tests__/polling.test.ts`
- `src/lib/livechat/__tests__/auth.test.ts`
- `src/lib/livechat/__tests__/replyOptimistic.test.ts`

Modify:

- `src/app/agents.tsx`
- `src/app/settings.tsx`
- `src/app/account-settings.tsx`
- `src/app/livechat.tsx`
- `src/app/index.tsx`
- `src/lib/notifications/push.ts`
- `src/lib/notifications/__tests__/push.test.ts`

Do not modify backend files. Do not stage the unrelated local changes in `src/lib/api.ts` or `src/lib/__tests__/api.test.ts`.

---

### Task 1: Cache primitives and keys

**Files:**
- Create: `src/lib/data/cacheKeys.ts`
- Create: `src/lib/data/cache.ts`
- Test: `src/lib/data/__tests__/cache.test.ts`

- [ ] **Step 1: Write the failing cache tests**

Create `src/lib/data/__tests__/cache.test.ts`:

```ts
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm test -- --runInBand src/lib/data/__tests__/cache.test.ts
```

Expected: FAIL because `src/lib/data/cache.ts` does not exist.

- [ ] **Step 3: Create the cache keys**

Create `src/lib/data/cacheKeys.ts`:

```ts
export const CACHE_KEYS = {
  auth: "livechat:auth",
  conversations: "livechat:conversations",
  agents: "livechat:agents",
  messages: (conversationId: number) => `livechat:messages:${conversationId}`,
  settings: "livechat:settings",
  account: "livechat:account",
} as const;

export const CACHE_TTL = {
  auth: 30_000,
  conversations: 30_000,
  agents: 60_000,
  messages: 5_000,
  settings: 60_000,
  account: 60_000,
} as const;
```

- [ ] **Step 4: Create the cache implementation**

Create `src/lib/data/cache.ts`:

```ts
export type CachedEntry<T> = {
  value: T;
  updatedAt: number;
  ttlMs: number;
};

export type CacheSnapshot<T> = {
  value: T;
  updatedAt: number;
  stale: boolean;
};

export type CachedFetchOptions = {
  ttlMs: number;
  force?: boolean;
};

const entries = new Map<string, CachedEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<() => void>>();
const versions = new Map<string, number>();
let generation = 0;

function notify(key: string): void {
  listeners.get(key)?.forEach((listener) => listener());
}

function bumpVersion(key: string): void {
  versions.set(key, (versions.get(key) ?? 0) + 1);
}

export function readCached<T>(key: string): CacheSnapshot<T> | undefined {
  const entry = entries.get(key) as CachedEntry<T> | undefined;
  if (!entry) return undefined;

  return {
    value: entry.value,
    updatedAt: entry.updatedAt,
    stale: Date.now() - entry.updatedAt >= entry.ttlMs,
  };
}

export function setCached<T>(key: string, value: T, ttlMs: number): void {
  entries.set(key, { value, updatedAt: Date.now(), ttlMs });
  notify(key);
}

export function mutateCached<T>(
  key: string,
  updater: (current: T | undefined) => T,
  ttlMs: number,
): void {
  const current = (entries.get(key) as CachedEntry<T> | undefined)?.value;
  setCached(key, updater(current), ttlMs);
}

export function invalidateCached(key: string): void {
  bumpVersion(key);
  inFlight.delete(key);
  if (entries.delete(key)) notify(key);
}

export function invalidateCachedPrefix(prefix: string): void {
  const keys = new Set<string>([...entries.keys(), ...inFlight.keys()]);

  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    bumpVersion(key);
    inFlight.delete(key);
    if (entries.delete(key)) notify(key);
  }
}

export function clearAllCached(): void {
  entries.clear();
  inFlight.clear();
  versions.clear();
  generation += 1;

  for (const key of Array.from(listeners.keys())) {
    notify(key);
  }
}

export function subscribeCached(key: string, listener: () => void): () => void {
  const keyListeners = listeners.get(key) ?? new Set<() => void>();
  listeners.set(key, keyListeners);
  keyListeners.add(listener);

  return () => {
    keyListeners.delete(listener);
    if (keyListeners.size === 0) listeners.delete(key);
  };
}

export async function fetchCached<T>(
  key: string,
  fetcher: () => Promise<T>,
  { ttlMs, force = false }: CachedFetchOptions,
): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;

  const snapshot = readCached<T>(key);
  if (!force && snapshot && !snapshot.stale) return snapshot.value;

  const requestGeneration = generation;
  const requestVersion = versions.get(key) ?? 0;
  let promise: Promise<T>;

  promise = fetcher()
    .then((value) => {
      if (requestGeneration === generation && (versions.get(key) ?? 0) === requestVersion) {
        setCached(key, value, ttlMs);
      }
      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}
```

- [ ] **Step 5: Run the cache tests**

Run:

```bash
npm test -- --runInBand src/lib/data/__tests__/cache.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/data/cache.ts src/lib/data/cacheKeys.ts src/lib/data/__tests__/cache.test.ts
git commit -m "feat: add livechat memory cache"
```

---

### Task 2: Cache-first resource state

**Files:**
- Create: `src/lib/data/cachedResource.ts`
- Test: `src/lib/data/__tests__/cachedResource.test.ts`

- [ ] **Step 1: Write the failing resource-state tests**

Create `src/lib/data/__tests__/cachedResource.test.ts`:

```ts
import { describe, expect, it } from "@jest/globals";
import { cachedResourceReducer, createCachedResourceState } from "../cachedResource";

describe("cached resource state", () => {
  it("renders cached data immediately without loading", () => {
    const state = createCachedResourceState(
      { value: ["cached"], updatedAt: 100, stale: false },
      true,
    );

    expect(state.data).toEqual(["cached"]);
    expect(state.isLoading).toBe(false);
    expect(state.updatedAt).toBe(100);
  });

  it("shows loading only when there is no data", () => {
    expect(createCachedResourceState<string>(undefined, true).isLoading).toBe(true);
    expect(createCachedResourceState(undefined, true, "initial").isLoading).toBe(false);
    expect(createCachedResourceState<string>(undefined, false).isLoading).toBe(false);
  });

  it("uses refreshing instead of loading when data exists", () => {
    const state = createCachedResourceState(undefined, true, "cached");
    const refreshing = cachedResourceReducer(state, { type: "refreshStart", enabled: true });

    expect(refreshing.isRefreshing).toBe(true);
    expect(refreshing.isLoading).toBe(false);
  });

  it("keeps cached data when a refresh fails", () => {
    const state = createCachedResourceState(undefined, true, "cached");
    const failed = cachedResourceReducer(state, { type: "error" });

    expect(failed.data).toBe("cached");
    expect(failed.error).toBe(true);
    expect(failed.isRefreshing).toBe(false);
  });

  it("replaces data and clears errors after success", () => {
    const state = createCachedResourceState(undefined, true, "old");
    const failed = cachedResourceReducer(state, { type: "error" });
    const success = cachedResourceReducer(failed, {
      type: "success",
      value: "new",
      updatedAt: 200,
    });

    expect(success.data).toBe("new");
    expect(success.updatedAt).toBe(200);
    expect(success.error).toBe(false);
    expect(success.isRefreshing).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm test -- --runInBand src/lib/data/__tests__/cachedResource.test.ts
```

Expected: FAIL because `src/lib/data/cachedResource.ts` does not exist.

- [ ] **Step 3: Create the pure resource state**

Create `src/lib/data/cachedResource.ts`:

```ts
import type { CacheSnapshot } from "./cache";

export type CachedResourceState<T> = {
  data: T | undefined;
  isLoading: boolean;
  isRefreshing: boolean;
  error: boolean;
  updatedAt: number | null;
};

export type CachedResourceAction<T> =
  | { type: "reset"; snapshot: CacheSnapshot<T> | undefined; enabled: boolean; initialData?: T }
  | { type: "refreshStart"; enabled: boolean }
  | { type: "success"; value: T; updatedAt: number }
  | { type: "error" };

export function createCachedResourceState<T>(
  snapshot: CacheSnapshot<T> | undefined,
  enabled: boolean,
  initialData?: T,
): CachedResourceState<T> {
  const data = snapshot?.value ?? initialData;

  return {
    data,
    isLoading: enabled && data === undefined,
    isRefreshing: false,
    error: false,
    updatedAt: snapshot?.updatedAt ?? null,
  };
}

export function cachedResourceReducer<T>(
  state: CachedResourceState<T>,
  action: CachedResourceAction<T>,
): CachedResourceState<T> {
  switch (action.type) {
    case "reset":
      return createCachedResourceState(action.snapshot, action.enabled, action.initialData);
    case "refreshStart":
      return {
        ...state,
        isLoading: action.enabled && state.data === undefined,
        isRefreshing: state.data !== undefined,
        error: false,
      };
    case "success":
      return {
        data: action.value,
        isLoading: false,
        isRefreshing: false,
        error: false,
        updatedAt: action.updatedAt,
      };
    case "error":
      return {
        ...state,
        isLoading: false,
        isRefreshing: false,
        error: true,
      };
    default:
      return state;
  }
}
```

- [ ] **Step 4: Run the resource-state tests**

Run:

```bash
npm test -- --runInBand src/lib/data/__tests__/cachedResource.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/data/cachedResource.ts src/lib/data/__tests__/cachedResource.test.ts
git commit -m "feat: add cache-first resource state"
```

---

### Task 3: Cache-first React hook

**Files:**
- Create: `src/lib/data/useCachedResource.ts`

- [ ] **Step 1: Create the hook**

Create `src/lib/data/useCachedResource.ts`:

```ts
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchCached, readCached, subscribeCached } from "./cache";
import {
  cachedResourceReducer,
  createCachedResourceState,
  type CachedResourceState,
} from "./cachedResource";

export type UseCachedResourceOptions<T> = {
  ttlMs: number;
  enabled?: boolean;
  initialData?: T;
};

export function useCachedResource<T>(
  key: string,
  fetcher: () => Promise<T>,
  { ttlMs, enabled = true, initialData }: UseCachedResourceOptions<T>,
): CachedResourceState<T> & { refresh: () => Promise<void> } {
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const mountedRef = useRef(true);
  const [state, setState] = useState<CachedResourceState<T>>(() =>
    createCachedResourceState(readCached<T>(key), enabled, initialData),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(
    async (force = true) => {
      setState((current) => cachedResourceReducer(current, { type: "refreshStart", enabled }));

      try {
        const value = await fetchCached(key, fetcherRef.current, { ttlMs, force });
        if (!mountedRef.current) return;
        setState((current) =>
          cachedResourceReducer(current, {
            type: "success",
            value,
            updatedAt: Date.now(),
          }),
        );
      } catch {
        if (!mountedRef.current) return;
        setState((current) => cachedResourceReducer(current, { type: "error" }));
      }
    },
    [enabled, key, ttlMs],
  );

  useEffect(() => {
    const snapshot = readCached<T>(key);
    setState((current) =>
      cachedResourceReducer(current, {
        type: "reset",
        snapshot,
        enabled,
        initialData,
      }),
    );

    const unsubscribe = subscribeCached(key, () => {
      const next = readCached<T>(key);
      if (!next) return;
      setState((current) =>
        cachedResourceReducer(current, {
          type: "success",
          value: next.value,
          updatedAt: next.updatedAt,
        }),
      );
    });

    if (enabled && (!snapshot || snapshot.stale)) {
      void refresh(false);
    }

    return unsubscribe;
  }, [enabled, initialData, key, refresh]);

  const refreshResource = useCallback(() => refresh(true), [refresh]);

  return { ...state, refresh: refreshResource };
}
```

- [ ] **Step 2: Typecheck the new hook**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`. There must be no errors in `src/lib/data/useCachedResource.ts`.

- [ ] **Step 3: Commit**

```bash
git add src/lib/data/useCachedResource.ts
git commit -m "feat: add cache-first resource hook"
```

---

### Task 4: Polling loop and foreground hook

**Files:**
- Create: `src/lib/data/polling.ts`
- Create: `src/lib/data/usePolling.ts`
- Test: `src/lib/data/__tests__/polling.test.ts`

- [ ] **Step 1: Write the failing polling tests**

Create `src/lib/data/__tests__/polling.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createPollingLoop, nextPollDelay } from "../polling";

const scheduler = {
  setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("nextPollDelay", () => {
  it("resets after success", () => {
    expect(nextPollDelay(40_000, true, 5_000, 60_000)).toBe(5_000);
  });

  it("doubles after failure and caps at the maximum", () => {
    expect(nextPollDelay(5_000, false, 5_000, 60_000)).toBe(10_000);
    expect(nextPollDelay(40_000, false, 5_000, 60_000)).toBe(60_000);
    expect(nextPollDelay(60_000, false, 5_000, 60_000)).toBe(60_000);
  });
});

describe("createPollingLoop", () => {
  it("backs off after failures and resets after success", async () => {
    const task = jest
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(true);

    const loop = createPollingLoop(task, { intervalMs: 5_000, maxIntervalMs: 60_000 }, scheduler);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(10_000);
    expect(task).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(20_000);
    expect(task).toHaveBeenCalledTimes(3);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(4);

    loop.stop();
  });

  it("stops scheduling after stop is called", async () => {
    const task = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
    const loop = createPollingLoop(task, { intervalMs: 5_000, maxIntervalMs: 60_000 }, scheduler);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(1);

    loop.stop();
    await jest.advanceTimersByTimeAsync(60_000);

    expect(task).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm test -- --runInBand src/lib/data/__tests__/polling.test.ts
```

Expected: FAIL because `src/lib/data/polling.ts` does not exist.

- [ ] **Step 3: Create the polling loop**

Create `src/lib/data/polling.ts`:

```ts
export type PollingOptions = {
  intervalMs: number;
  maxIntervalMs?: number;
};

export type PollingScheduler = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export function nextPollDelay(
  currentMs: number,
  success: boolean,
  intervalMs: number,
  maxIntervalMs: number,
): number {
  if (success) return intervalMs;
  return Math.min(currentMs * 2, maxIntervalMs);
}

export function createPollingLoop(
  task: () => Promise<boolean>,
  { intervalMs, maxIntervalMs = 60_000 }: PollingOptions,
  scheduler: PollingScheduler,
): { stop: () => void } {
  let delay = intervalMs;
  let stopped = false;
  let handle: unknown;

  const run = async () => {
    let success = false;

    try {
      success = await task();
    } catch {
      success = false;
    }

    if (stopped) return;

    delay = nextPollDelay(delay, success, intervalMs, maxIntervalMs);
    handle = scheduler.setTimeout(run, delay);
  };

  handle = scheduler.setTimeout(run, delay);

  return {
    stop() {
      stopped = true;
      if (handle !== undefined) scheduler.clearTimeout(handle);
    },
  };
}
```

- [ ] **Step 4: Run the polling tests**

Run:

```bash
npm test -- --runInBand src/lib/data/__tests__/polling.test.ts
```

Expected: PASS.

- [ ] **Step 5: Create the foreground-aware hook**

Create `src/lib/data/usePolling.ts`:

```ts
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { createPollingLoop } from "./polling";

export type UsePollingOptions = {
  intervalMs: number;
  maxIntervalMs?: number;
  enabled?: boolean;
};

export function usePolling(
  task: () => Promise<boolean>,
  { intervalMs, maxIntervalMs = 60_000, enabled = true }: UsePollingOptions,
): void {
  const taskRef = useRef(task);
  taskRef.current = task;
  const [appActive, setAppActive] = useState(AppState.currentState === "active");

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setAppActive(state === "active");
    });

    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!enabled || !appActive) return;

    const loop = createPollingLoop(
      () => taskRef.current(),
      { intervalMs, maxIntervalMs },
      {
        setTimeout: (callback, ms) => setTimeout(callback, ms),
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
    );

    return () => loop.stop();
  }, [appActive, enabled, intervalMs, maxIntervalMs]);
}
```

- [ ] **Step 6: Typecheck the polling hook**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`.

- [ ] **Step 7: Commit**

```bash
git add src/lib/data/polling.ts src/lib/data/usePolling.ts src/lib/data/__tests__/polling.test.ts
git commit -m "feat: add foreground polling with backoff"
```

---

### Task 5: Shared single-flight auth

**Files:**
- Create: `src/lib/livechat/auth.ts`
- Test: `src/lib/livechat/__tests__/auth.test.ts`

- [ ] **Step 1: Write the failing auth tests**

Create `src/lib/livechat/__tests__/auth.test.ts`:

```ts
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("../../api", () => ({
  __esModule: true,
  api: { get: jest.fn() },
}));

import { api } from "../../api";
import { clearAllCached } from "../../data/cache";
import { checkLivechatAuth } from "../auth";

const get = jest.mocked(api.get);

beforeEach(() => {
  jest.clearAllMocks();
  clearAllCached();
  get.mockResolvedValue({
    data: { user: { id: 1, username: "admin", email: "admin@example.com" } },
  } as never);
});

describe("checkLivechatAuth", () => {
  it("shares one auth request across concurrent callers", async () => {
    const [first, second] = await Promise.all([checkLivechatAuth(), checkLivechatAuth()]);

    expect(first.user.username).toBe("admin");
    expect(second.user.username).toBe("admin");
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("/api/mobile/livechat/auth/me");
  });

  it("reuses the cached auth result", async () => {
    await checkLivechatAuth();
    await checkLivechatAuth();

    expect(get).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failed auth check", async () => {
    get.mockRejectedValueOnce(new Error("offline"));

    await expect(checkLivechatAuth()).rejects.toThrow("offline");
    await expect(checkLivechatAuth()).resolves.toEqual({
      user: { id: 1, username: "admin", email: "admin@example.com" },
    });

    expect(get).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm test -- --runInBand src/lib/livechat/__tests__/auth.test.ts
```

Expected: FAIL because `src/lib/livechat/auth.ts` does not exist.

- [ ] **Step 3: Create the shared auth module**

Create `src/lib/livechat/auth.ts`:

```ts
import { api } from "../api";
import { fetchCached, invalidateCached } from "../data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../data/cacheKeys";

export interface LivechatUser {
  id: number;
  username: string;
  email?: string | null;
}

export interface AuthMeResponse {
  user: LivechatUser;
}

export async function fetchLivechatAuth(): Promise<AuthMeResponse> {
  const response = await api.get("/api/mobile/livechat/auth/me");
  return response.data as AuthMeResponse;
}

export function checkLivechatAuth(force = false): Promise<AuthMeResponse> {
  return fetchCached(CACHE_KEYS.auth, fetchLivechatAuth, {
    ttlMs: CACHE_TTL.auth,
    force,
  });
}

export function clearLivechatAuth(): void {
  invalidateCached(CACHE_KEYS.auth);
}
```

- [ ] **Step 4: Run the auth tests**

Run:

```bash
npm test -- --runInBand src/lib/livechat/__tests__/auth.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/livechat/auth.ts src/lib/livechat/__tests__/auth.test.ts
git commit -m "feat: add single-flight livechat auth"
```

---

### Task 6: Cache-first agents screen

**Files:**
- Modify: `src/app/agents.tsx`

- [ ] **Step 1: Replace imports, state, and fetch logic**

In `src/app/agents.tsx`, replace the import block and the state/`fetchAgents` block with:

```tsx
import React, { useEffect, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, FlatList, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import api from "../lib/api";
import { mutateCached } from "../lib/data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../lib/data/cacheKeys";
import { useCachedResource } from "../lib/data/useCachedResource";

interface Agent {
  id: number;
  name: string;
  email: string | null;
  status: "online" | "offline";
  createdAt: string;
}

export default function AgentsScreen() {
  const fetchAgents = async (): Promise<Agent[]> => {
    const response = await api.get("/api/mobile/livechat/agents");
    return Array.isArray(response.data) ? response.data : [];
  };

  const { data, isLoading, isRefreshing, error, refresh } = useCachedResource<Agent[]>(
    CACHE_KEYS.agents,
    fetchAgents,
    { ttlMs: CACHE_TTL.agents },
  );
  const agents = data ?? [];
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (error) Alert.alert("Error", "Failed to fetch agents");
  }, [error]);

  const updateAgents = (updater: (current: Agent[]) => Agent[]) => {
    mutateCached<Agent[]>(
      CACHE_KEYS.agents,
      (current) => updater(current ?? []),
      CACHE_TTL.agents,
    );
  };
```

- [ ] **Step 2: Replace direct `setAgents` mutations**

In `addAgent`, replace:

```tsx
setAgents([...agents, response.data]);
```

with:

```tsx
updateAgents((current) => [...current, response.data as Agent]);
```

In `toggleStatus`, replace:

```tsx
setAgents(agents.map((a) => (a.id === agent.id ? response.data : a)));
```

with:

```tsx
updateAgents((current) =>
  current.map((a) => (a.id === agent.id ? (response.data as Agent) : a)),
);
```

In `deleteAgent`, replace:

```tsx
setAgents(agents.filter((a) => a.id !== agent.id));
```

with:

```tsx
updateAgents((current) => current.filter((a) => a.id !== agent.id));
```

In `editAgent`, replace:

```tsx
setAgents(agents.map((a) => (a.id === agent.id ? response.data : a)));
```

with:

```tsx
updateAgents((current) =>
  current.map((a) => (a.id === agent.id ? (response.data as Agent) : a)),
);
```

- [ ] **Step 3: Replace the loading and list rendering**

Replace:

```tsx
if (loading) {
```

with:

```tsx
if (isLoading) {
```

Replace the header right placeholder:

```tsx
<View style={styles.headerButton} />
```

with:

```tsx
{isRefreshing ? (
  <ActivityIndicator size="small" color="#fff" />
) : (
  <View style={styles.headerButton} />
)}
```

Replace the `FlatList` opening props with:

```tsx
<FlatList
  data={agents}
  keyExtractor={(item) => item.id.toString()}
  contentContainerStyle={styles.listContainer}
  refreshing={isRefreshing}
  onRefresh={refresh}
  initialNumToRender={12}
  maxToRenderPerBatch={12}
  windowSize={7}
  updateCellsBatchingPeriod={50}
  removeClippedSubviews={Platform.OS === "android"}
```

Add `Platform` to the React Native import:

```tsx
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, FlatList, ActivityIndicator, Platform } from "react-native";
```

- [ ] **Step 4: Typecheck**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`. No errors in `src/app/agents.tsx`.

- [ ] **Step 5: Commit**

```bash
git add src/app/agents.tsx
git commit -m "perf: render agents from cache"
```

---

### Task 7: Cache-first settings screen

**Files:**
- Modify: `src/app/settings.tsx`

- [ ] **Step 1: Add imports and settings type**

In `src/app/settings.tsx`, add:

```tsx
import { invalidateCached, readCached } from "../lib/data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../lib/data/cacheKeys";
import { useCachedResource } from "../lib/data/useCachedResource";

interface SettingsData {
  adminEmail?: string;
  retentionDays?: number;
  staleMinutes?: number;
  telegramChatId?: string;
  telegramConfigured?: boolean;
}
```

- [ ] **Step 2: Replace state initialization and fetch logic**

Replace the state block and old `fetchSettings`/`useEffect` with:

```tsx
  const cachedSettings = readCached<SettingsData>(CACHE_KEYS.settings)?.value;
  const [adminEmail, setAdminEmail] = useState(cachedSettings?.adminEmail ?? "");
  const [retentionDays, setRetentionDays] = useState(String(cachedSettings?.retentionDays ?? 30));
  const [staleMinutes, setStaleMinutes] = useState(String(cachedSettings?.staleMinutes ?? 10));
  const [telegramChatId, setTelegramChatId] = useState(cachedSettings?.telegramChatId ?? "");
  const [savedTelegramChatId, setSavedTelegramChatId] = useState(cachedSettings?.telegramChatId ?? "");
  const [telegramConfigured, setTelegramConfigured] = useState(cachedSettings?.telegramConfigured ?? true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const { data, isLoading, isRefreshing, error, refresh } = useCachedResource<SettingsData>(
    CACHE_KEYS.settings,
    async () => {
      const response = await api.get("/api/mobile/livechat/settings");
      return response.data as SettingsData;
    },
    { ttlMs: CACHE_TTL.settings },
  );

  useEffect(() => {
    if (!data) return;
    setAdminEmail(data.adminEmail || "");
    setRetentionDays(String(data.retentionDays || 30));
    setStaleMinutes(String(data.staleMinutes || 10));
    setTelegramChatId(data.telegramChatId || "");
    setSavedTelegramChatId(data.telegramChatId || "");
    setTelegramConfigured(data.telegramConfigured ?? true);
  }, [data]);

  useEffect(() => {
    if (error) Alert.alert("Error", "Failed to fetch settings");
  }, [error]);
```

Delete the old `const [loading, setLoading] = useState(true);`, old `const fetchSettings = async () => { ... };`, and old `useEffect(() => { fetchSettings(); }, []);`.

- [ ] **Step 3: Invalidate settings after save**

In `save`, replace:

```tsx
      setSavedTelegramChatId(response.data.telegramChatId || "");
      setTelegramConfigured(response.data.telegramConfigured ?? true);
```

with:

```tsx
      setSavedTelegramChatId(response.data.telegramChatId || "");
      setTelegramConfigured(response.data.telegramConfigured ?? true);
      invalidateCached(CACHE_KEYS.settings);
      void refresh();
```

- [ ] **Step 4: Replace the loading and header refresh UI**

Replace:

```tsx
  if (loading) {
```

with:

```tsx
  if (isLoading) {
```

Replace the header right placeholder:

```tsx
        <View style={styles.headerButton} />
```

with:

```tsx
        {isRefreshing ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <View style={styles.headerButton} />
        )}
```

- [ ] **Step 5: Typecheck**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`. No errors in `src/app/settings.tsx`.

- [ ] **Step 6: Commit**

```bash
git add src/app/settings.tsx
git commit -m "perf: render settings from cache"
```

---

### Task 8: Cache-first account screen

**Files:**
- Modify: `src/app/account-settings.tsx`

- [ ] **Step 1: Add imports and cached initialization**

In `src/app/account-settings.tsx`, add:

```tsx
import { invalidateCached, readCached } from "../lib/data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../lib/data/cacheKeys";
import { useCachedResource } from "../lib/data/useCachedResource";
import { fetchLivechatAuth, type AuthMeResponse } from "../lib/livechat/auth";
```

Replace the initial account state with:

```tsx
  const cachedAccount = readCached<AuthMeResponse>(CACHE_KEYS.account)?.value;
  const [user, setUser] = useState<any>(cachedAccount?.user ?? null);
  const [username, setUsername] = useState(cachedAccount?.user.username ?? "");
```

Keep the rest of the form state unchanged.

- [ ] **Step 2: Replace user fetching with the hook**

Replace the old `useEffect(() => { fetchUser(); }, []);` and the old `fetchUser` function with:

```tsx
  const { data, isLoading, isRefreshing, error, refresh } = useCachedResource<AuthMeResponse>(
    CACHE_KEYS.account,
    fetchLivechatAuth,
    { ttlMs: CACHE_TTL.account },
  );

  useEffect(() => {
    if (!data?.user) return;
    setUser(data.user);
    setUsername(data.user.username);
  }, [data]);

  useEffect(() => {
    if (!error) return;
    Alert.alert("Error", "Failed to fetch user");
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [error]);
```

- [ ] **Step 3: Invalidate account/auth cache after mutations**

In `verifyEmailChange`, after `setUser({ ...user, email: res.data.email });`, add:

```tsx
      invalidateCached(CACHE_KEYS.account);
      invalidateCached(CACHE_KEYS.auth);
      void refresh();
```

In `updateUsername`, after `setUser({ ...user, username: res.data.username });`, add:

```tsx
      invalidateCached(CACHE_KEYS.account);
      invalidateCached(CACHE_KEYS.auth);
      void refresh();
```

- [ ] **Step 4: Replace loading and header refresh UI**

Replace:

```tsx
  if (loading) {
```

with:

```tsx
  if (isLoading) {
```

Replace the header right placeholder:

```tsx
        <View style={styles.headerButton} />
```

with:

```tsx
        {isRefreshing ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <View style={styles.headerButton} />
        )}
```

- [ ] **Step 5: Typecheck**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`. No errors in `src/app/account-settings.tsx`.

- [ ] **Step 6: Commit**

```bash
git add src/app/account-settings.tsx
git commit -m "perf: render account settings from cache"
```

---

### Task 9: Optimistic reply list helpers

**Files:**
- Create: `src/lib/livechat/replyOptimistic.ts`
- Test: `src/lib/livechat/__tests__/replyOptimistic.test.ts`

- [ ] **Step 1: Write the failing optimistic tests**

Create `src/lib/livechat/__tests__/replyOptimistic.test.ts`:

```ts
import { describe, expect, it } from "@jest/globals";
import {
  appendOptimisticReply,
  mergeServerMessages,
  reconcileOptimisticReply,
  rollbackOptimisticReply,
  type LivechatMessage,
} from "../replyOptimistic";

const saved: LivechatMessage = {
  id: 10,
  sender: "agent",
  body: "Saved",
  createdAt: "2026-01-01T00:00:01.000Z",
};

const pending: LivechatMessage = {
  id: -1,
  sender: "agent",
  body: "Pending",
  createdAt: "2026-01-01T00:00:00.000Z",
  pending: true,
};

describe("optimistic reply helpers", () => {
  it("appends a pending message", () => {
    expect(appendOptimisticReply([saved], pending)).toEqual([saved, pending]);
  });

  it("replaces a pending message with the saved server message", () => {
    expect(reconcileOptimisticReply([saved, pending], -1, saved)).toEqual([
      saved,
      { ...saved, pending: false },
    ]);
  });

  it("removes a pending message on failure", () => {
    expect(rollbackOptimisticReply([saved, pending], -1)).toEqual([saved]);
  });

  it("keeps pending messages when a background refresh merges server data", () => {
    expect(mergeServerMessages([saved], [pending])).toEqual([saved, pending]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm test -- --runInBand src/lib/livechat/__tests__/replyOptimistic.test.ts
```

Expected: FAIL because `src/lib/livechat/replyOptimistic.ts` does not exist.

- [ ] **Step 3: Create the optimistic helpers**

Create `src/lib/livechat/replyOptimistic.ts`:

```ts
export interface LivechatMessage {
  id: number;
  sender: string;
  body: string;
  createdAt: string;
  pending?: boolean;
}

export function appendOptimisticReply(
  messages: LivechatMessage[],
  message: LivechatMessage,
): LivechatMessage[] {
  return [...messages, message];
}

export function reconcileOptimisticReply(
  messages: LivechatMessage[],
  temporaryId: number,
  saved: LivechatMessage,
): LivechatMessage[] {
  return messages.map((message) =>
    message.id === temporaryId ? { ...saved, pending: false } : message,
  );
}

export function rollbackOptimisticReply(
  messages: LivechatMessage[],
  temporaryId: number,
): LivechatMessage[] {
  return messages.filter((message) => message.id !== temporaryId);
}

export function mergeServerMessages(
  serverMessages: LivechatMessage[],
  current: LivechatMessage[],
): LivechatMessage[] {
  return [...serverMessages, ...current.filter((message) => message.pending)];
}
```

- [ ] **Step 4: Run the optimistic tests**

Run:

```bash
npm test -- --runInBand src/lib/livechat/__tests__/replyOptimistic.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/livechat/replyOptimistic.ts src/lib/livechat/__tests__/replyOptimistic.test.ts
git commit -m "feat: add optimistic reply helpers"
```

---

### Task 10: Push registration deduplication and 401 suspension

**Files:**
- Modify: `src/lib/notifications/push.ts`
- Modify: `src/lib/notifications/__tests__/push.test.ts`

- [ ] **Step 1: Add failing push tests**

In `src/lib/notifications/__tests__/push.test.ts`, update the import from `../push` to include:

```ts
  __resetPushRegistrationStateForTests,
```

Update `beforeEach` to reset module state before enabling auth:

```ts
beforeEach(() => {
  jest.clearAllMocks();
  __resetPushRegistrationStateForTests();
  setPushAuthEnabled(true);
  consumePendingConversationId();
  constants.expoConfig = { extra: { eas: { projectId: "test-project-id" } } };
  constants.easConfig = null;
  mockIsDevice = true;
  getPermissions.mockResolvedValue({ granted: true, status: "granted" } as never);
  requestPermissions.mockResolvedValue({ granted: true, status: "granted" } as never);
  getToken.mockResolvedValue({ data: "ExponentPushToken[unit]" } as never);
  getDeviceToken.mockResolvedValue({ type: "android", data: "fcm-native-token" } as never);
  post.mockResolvedValue({ data: { ok: true } } as never);
});
```

Add this block after the existing `describe("registerForPushIfPermitted", ...)` block:

```ts
describe("push registration deduplication", () => {
  it("shares one registration request for concurrent callers", async () => {
    let resolvePost!: (value: { data: { ok: boolean } }) => void;
    post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        }) as never,
    );

    const first = registerForPushIfPermitted();
    const second = registerForPushIfPermitted();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(post).toHaveBeenCalledTimes(1);
    resolvePost({ data: { ok: true } });

    await expect(Promise.all([first, second])).resolves.toEqual([
      "ExponentPushToken[unit]",
      "ExponentPushToken[unit]",
    ]);
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("skips registering the same token twice", async () => {
    await expect(registerForPushNotifications()).resolves.toBe("ExponentPushToken[unit]");
    post.mockClear();
    getToken.mockClear();

    await expect(registerForPushNotifications()).resolves.toBe("ExponentPushToken[unit]");

    expect(getToken).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("stops retrying after 401 until auth is enabled again", async () => {
    post.mockRejectedValueOnce({ response: { status: 401 } });

    await expect(registerForPushIfPermitted()).resolves.toBeNull();
    await expect(registerForPushIfPermitted()).resolves.toBeNull();
    expect(post).toHaveBeenCalledTimes(1);

    setPushAuthEnabled(true);

    await expect(registerForPushIfPermitted()).resolves.toBe("ExponentPushToken[unit]");
    expect(post).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: Run the push tests to verify they fail**

Run:

```bash
npm test -- --runInBand src/lib/notifications/__tests__/push.test.ts
```

Expected: FAIL because `__resetPushRegistrationStateForTests` is not exported and deduplication is not implemented.

- [ ] **Step 3: Add push registration state**

In `src/lib/notifications/push.ts`, replace:

```ts
let pushAuthEnabled = false;

export function setPushAuthEnabled(enabled: boolean): void {
  pushAuthEnabled = enabled;
}
```

with:

```ts
let pushAuthEnabled = false;
let pushAuthRejected = false;
let registrationInFlight: Promise<string | null> | null = null;
let registeredToken: string | null = null;

export function setPushAuthEnabled(enabled: boolean): void {
  pushAuthEnabled = enabled;
  if (enabled) pushAuthRejected = false;
}

export function __resetPushRegistrationStateForTests(): void {
  pushAuthEnabled = false;
  pushAuthRejected = false;
  registrationInFlight = null;
  registeredToken = null;
}
```

- [ ] **Step 4: Replace `registerDeviceToken` with single-flight registration**

Replace the existing `async function registerDeviceToken(): Promise<string | null> { ... }` with:

```ts
function registerDeviceToken(): Promise<string | null> {
  if (registrationInFlight) return registrationInFlight;

  registrationInFlight = performDeviceTokenRegistration().finally(() => {
    registrationInFlight = null;
  });

  return registrationInFlight;
}

async function performDeviceTokenRegistration(): Promise<string | null> {
  try {
    if (!Device.isDevice) return null;
    if (!pushAuthEnabled || pushAuthRejected) return null;

    if (Platform.OS === "android") {
      await ensureLivechatNotificationChannel();
    }

    let token: string;
    if (Platform.OS === "android") {
      const deviceToken = await Notifications.getDevicePushTokenAsync();
      token = deviceToken.data;
    } else {
      const projectId = getProjectId();
      if (!projectId) return null;
      const expoToken = await Notifications.getExpoPushTokenAsync({ projectId });
      token = expoToken.data;
    }

    if (registeredToken === token) return token;

    try {
      await api.post("/api/mobile/livechat/push/register", {
        token,
        platform: Platform.OS === "android" ? "android" : "ios",
      });
      await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
      registeredToken = token;
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 401 || status === 403) {
        pushAuthRejected = true;
        setPushAuthEnabled(false);
      }
      return null;
    }

    return token;
  } catch {
    return null;
  }
}
```

- [ ] **Step 5: Add early auth guard and blocked guard**

Replace:

```ts
export async function registerForPushNotifications(): Promise<string | null> {
  if (!Device.isDevice) return null;
  if ((await requestNotificationPermission()) !== "granted") return null;
  return registerDeviceToken();
}

export async function registerForPushIfPermitted(): Promise<string | null> {
  if (!pushAuthEnabled) return null;
  if ((await getNotificationPermission()) !== "granted") return null;
  return registerDeviceToken();
}
```

with:

```ts
export async function registerForPushNotifications(): Promise<string | null> {
  if (!pushAuthEnabled || pushAuthRejected) return null;
  if (!Device.isDevice) return null;
  if ((await requestNotificationPermission()) !== "granted") return null;
  return registerDeviceToken();
}

export async function registerForPushIfPermitted(): Promise<string | null> {
  if (!pushAuthEnabled || pushAuthRejected) return null;
  if ((await getNotificationPermission()) !== "granted") return null;
  return registerDeviceToken();
}
```

- [ ] **Step 6: Clear local token state on unregister**

In `unregisterForPushNotifications`, immediately after `setPushAuthEnabled(false);`, add:

```ts
  registeredToken = null;
  pushAuthRejected = false;
```

- [ ] **Step 7: Run the push tests**

Run:

```bash
npm test -- --runInBand src/lib/notifications/__tests__/push.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/lib/notifications/push.ts src/lib/notifications/__tests__/push.test.ts
git commit -m "perf: deduplicate push registration"
```

---

### Task 11: LiveChat cache-first loading and smart polling

**Files:**
- Modify: `src/app/livechat.tsx`

- [ ] **Step 1: Replace imports**

Replace the top imports in `src/app/livechat.tsx` with:

```tsx
import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  View,
  Text,
  FlatList,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Modal,
  AppState,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { router, useLocalSearchParams, useFocusEffect } from "expo-router";
import api from "../lib/api";
import { Conversation, fetchConversations } from "../lib/livechat/conversations";
import { notifyNewMessage, seedConversation } from "../lib/notifications/alertCoordinator";
import { consumePendingConversationId, clearPendingConversationId } from "../lib/notifications/pendingConversation";
import {
  registerForPushIfPermitted,
  setPushAuthEnabled,
  unregisterForPushNotifications,
} from "../lib/notifications/push";
import { clearLivechatConversationBubble } from "../lib/notifications/livechatBubbles";
import { clearAllCached, mutateCached, readCached, setCached } from "../lib/data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../lib/data/cacheKeys";
import { usePolling } from "../lib/data/usePolling";
import { checkLivechatAuth } from "../lib/livechat/auth";
import {
  appendOptimisticReply,
  mergeServerMessages,
  reconcileOptimisticReply,
  rollbackOptimisticReply,
  type LivechatMessage,
} from "../lib/livechat/replyOptimistic";
```

Replace the local `interface Message { ... }` with:

```tsx
type Message = LivechatMessage;
```

- [ ] **Step 2: Replace state and refs with cache-backed initialization**

Replace the state/ref block with:

```tsx
  const insets = useSafeAreaInsets();
  const [conversations, setConversations] = useState<Conversation[]>(
    () => readCached<Conversation[]>(CACHE_KEYS.conversations)?.value ?? [],
  );
  const [selectedConversation, setSelectedConversation] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [newMessage, setNewMessage] = useState("");
  const [loading, setLoading] = useState(
    () => !readCached<Conversation[]>(CACHE_KEYS.conversations),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [conversationsError, setConversationsError] = useState(false);
  const [authOk, setAuthOk] = useState(false);
  const [sending, setSending] = useState(false);
  const [agents, setAgents] = useState<any[]>(
    () => readCached<any[]>(CACHE_KEYS.agents)?.value ?? [],
  );
  const [menuVisible, setMenuVisible] = useState(false);
  const flatListRef = useRef<FlatList>(null);
  const lastMessageCountRef = useRef(0);
  const lastMessageIdRef = useRef<number>(0);
  const firstConversationLoadRef = useRef(true);
  const firstMessageLoadRef = useRef(true);
  const conversationsRef = useRef<Conversation[]>([]);
  const selectedConversationRef = useRef<number | null>(null);
  const handledParamRef = useRef<string | null>(null);
  const inFlightRef = useRef({ conversations: false, agents: false, messages: false });
  const pendingLoadsRef = useRef(0);
  const sendingRef = useRef(false);
  const seenMessageIdRef = useRef<Map<number, number>>(new Map());
  const params = useLocalSearchParams<{ conversationId?: string }>();
```

Delete `pushRegistrationAttemptedRef` and `retryTimeoutsRef`.

Add these helpers before the first `useEffect`:

```tsx
  const beginBackgroundLoad = () => {
    pendingLoadsRef.current += 1;
    setRefreshing(true);
  };

  const endBackgroundLoad = () => {
    pendingLoadsRef.current = Math.max(0, pendingLoadsRef.current - 1);
    if (pendingLoadsRef.current === 0) setRefreshing(false);
  };

  const updateConversations = (updater: (current: Conversation[]) => Conversation[]) => {
    setConversations((current) => {
      const next = updater(current);
      setCached(CACHE_KEYS.conversations, next, CACHE_TTL.conversations);
      return next;
    });
  };

  const handleAuthFailure = () => {
    setAuthOk(false);
    setPushAuthEnabled(false);
    clearAllCached();
    router.replace("/login");
  };
```

- [ ] **Step 3: Replace the init/AppState effect**

Replace the existing init effect and old `scheduleRetry` with:

```tsx
  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      const authenticated = await checkAuth();
      if (!cancelled && authenticated) {
        await Promise.allSettled([loadConversations(), loadAgents()]);
      }
      if (!cancelled) setLoading(false);
    };

    void init();

    const loadingGuard = setTimeout(() => {
      if (!cancelled) setLoading(false);
    }, 12000);

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;

      void (async () => {
        const authenticated = await checkAuth();
        if (!authenticated) return;

        const conversationsCache = readCached<Conversation[]>(CACHE_KEYS.conversations);
        const agentsCache = readCached<any[]>(CACHE_KEYS.agents);

        if (
          !conversationsCache ||
          conversationsCache.stale ||
          !agentsCache ||
          agentsCache.stale
        ) {
          await Promise.allSettled([loadConversations(), loadAgents()]);
        }

        const conversationId = selectedConversationRef.current;
        if (conversationId) {
          const messagesCache = readCached<Message[]>(CACHE_KEYS.messages(conversationId));
          if (!messagesCache || messagesCache.stale) {
            await loadMessages(conversationId).catch(() => {});
          }
        }
      })();
    });

    return () => {
      cancelled = true;
      clearTimeout(loadingGuard);
      appStateSub.remove();
    };
  }, []);
```

- [ ] **Step 4: Replace the selected-conversation effect**

Replace the existing selected-conversation effect with:

```tsx
  useEffect(() => {
    selectedConversationRef.current = selectedConversation;

    if (selectedConversation) {
      const opened = conversationsRef.current.find((c) => c.id === selectedConversation);
      if (opened) {
        seenMessageIdRef.current.set(selectedConversation, opened.lastMessageId ?? 0);
      }

      updateConversations((prev) =>
        prev.map((c) => (c.id === selectedConversation ? { ...c, unreadCount: 0 } : c)),
      );

      const cachedMessages = readCached<Message[]>(
        CACHE_KEYS.messages(selectedConversation),
      )?.value;
      setMessages(cachedMessages ?? []);
      lastMessageIdRef.current = 0;
      firstMessageLoadRef.current = true;
      void loadMessages(selectedConversation);
    } else {
      lastMessageIdRef.current = 0;
      firstMessageLoadRef.current = true;
    }
  }, [selectedConversation]);
```

- [ ] **Step 5: Add auto-scroll effect**

Add after the `conversationsRef` sync effect:

```tsx
  useEffect(() => {
    if (messages.length > lastMessageCountRef.current) {
      flatListRef.current?.scrollToEnd({ animated: true });
    }
    lastMessageCountRef.current = messages.length;
  }, [messages.length]);
```

- [ ] **Step 6: Replace `checkAuth`**

Replace the existing `checkAuth` function with:

```tsx
  const checkAuth = async () => {
    try {
      await checkLivechatAuth();
      setAuthOk(true);
      setPushAuthEnabled(true);
      void registerForPushIfPermitted();
      return true;
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 401 || status === 403) {
        handleAuthFailure();
        return false;
      }

      const cachedAuth = readCached(CACHE_KEYS.auth);
      if (cachedAuth) {
        setAuthOk(true);
        setPushAuthEnabled(true);
        void registerForPushIfPermitted();
        return true;
      }

      setAuthOk(false);
      setPushAuthEnabled(false);
      return false;
    }
  };
```

- [ ] **Step 7: Replace `loadAgents`**

Replace the existing `loadAgents` function with:

```tsx
  const loadAgents = async (): Promise<boolean> => {
    if (inFlightRef.current.agents) return true;
    inFlightRef.current.agents = true;
    beginBackgroundLoad();

    try {
      const res = await api.get("/api/mobile/livechat/agents");
      const next = Array.isArray(res.data) ? res.data : [];
      setAgents(next);
      setCached(CACHE_KEYS.agents, next, CACHE_TTL.agents);
      return true;
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 401 || status === 403) handleAuthFailure();
      return false;
    } finally {
      inFlightRef.current.agents = false;
      endBackgroundLoad();
    }
  };
```

- [ ] **Step 8: Replace `loadConversations`**

Replace the existing `loadConversations` function with:

```tsx
  const loadConversations = async (): Promise<boolean> => {
    if (inFlightRef.current.conversations) return true;
    inFlightRef.current.conversations = true;
    beginBackgroundLoad();

    try {
      const result = await fetchConversations();
      if (result.status === "unauthorized") {
        handleAuthFailure();
        return false;
      }
      if (result.status === "error") {
        setConversationsError(true);
        return false;
      }

      setConversationsError(false);

      const convs = result.conversations.map((conv) => {
        const seen = seenMessageIdRef.current.get(conv.id);
        if (
          selectedConversationRef.current === conv.id ||
          (seen != null && (conv.lastMessageId ?? 0) <= seen)
        ) {
          return { ...conv, unreadCount: 0 };
        }
        return conv;
      });

      if (firstConversationLoadRef.current) {
        firstConversationLoadRef.current = false;
        for (const conv of result.conversations) {
          seedConversation(conv.id, conv.lastMessageId ?? 0);
        }
      }

      for (const conv of convs) {
        if (conv.lastMessageId != null) {
          notifyNewMessage({
            conversationId: conv.id,
            messageId: conv.lastMessageId,
            sender: conv.lastMessageSender,
            muted: conv.muted,
          });
        }
      }

      setConversations(convs);
      setCached(CACHE_KEYS.conversations, convs, CACHE_TTL.conversations);
      return true;
    } catch {
      setConversationsError(true);
      return false;
    } finally {
      inFlightRef.current.conversations = false;
      endBackgroundLoad();
    }
  };
```

- [ ] **Step 9: Replace `loadMessages`**

Replace the existing `loadMessages` function with:

```tsx
  const loadMessages = async (conversationId: number): Promise<boolean> => {
    if (inFlightRef.current.messages) return true;
    inFlightRef.current.messages = true;
    beginBackgroundLoad();

    try {
      const res = await api.get(`/api/mobile/livechat/conversations/${conversationId}`);
      const data = res.data as any;
      const serverMessages = Array.isArray(data.messages) ? (data.messages as Message[]) : [];

      setMessages((current) => mergeServerMessages(serverMessages, current));
      setCached(CACHE_KEYS.messages(conversationId), serverMessages, CACHE_TTL.messages);

      if (data.status && data.status !== "open") {
        updateConversations((prev) => {
          const exists = prev.find((c) => c.id === conversationId);
          if (!exists) {
            return [
              ...prev,
              {
                id: conversationId,
                visitorName: data.visitorName ?? "Unknown User",
                visitorEmail: data.visitorEmail ?? "",
                status: data.status,
                lastMessageSender: null,
                lastMessageId: null,
                lastMessagePreview: null,
                unreadCount: 0,
                muted: false,
              },
            ];
          }
          return prev.map((c) =>
            c.id === conversationId ? { ...c, ...data, unreadCount: 0 } : c,
          );
        });
      }

      const conversation = data as Conversation;
      if (firstMessageLoadRef.current) {
        firstMessageLoadRef.current = false;
        lastMessageIdRef.current = conversation.lastMessageId ?? 0;
        seenMessageIdRef.current.set(conversationId, lastMessageIdRef.current);
      } else if (data.lastMessageId != null && data.lastMessageId > lastMessageIdRef.current) {
        notifyNewMessage({
          conversationId,
          messageId: data.lastMessageId,
          sender: data.lastMessageSender,
          muted: data.muted,
        });
        lastMessageIdRef.current = data.lastMessageId;
        seenMessageIdRef.current.set(conversationId, data.lastMessageId);
      }

      updateConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, ...data, unreadCount: 0 } : c)),
      );
      return true;
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 401 || status === 403) handleAuthFailure();
      return false;
    } finally {
      inFlightRef.current.messages = false;
      endBackgroundLoad();
    }
  };
```

- [ ] **Step 10: Add pollers before the loading return**

After `loadMessages` and before `if (loading)`, add:

```tsx
  usePolling(
    async () => {
      if (!authOk) return true;
      const [conversationsOk, agentsOk] = await Promise.all([
        loadConversations(),
        loadAgents(),
      ]);
      return conversationsOk && agentsOk;
    },
    { intervalMs: 15000, maxIntervalMs: 60000, enabled: authOk && !loading },
  );

  usePolling(
    async () => {
      const conversationId = selectedConversationRef.current;
      if (!conversationId || sendingRef.current) return true;
      return loadMessages(conversationId);
    },
    {
      intervalMs: 5000,
      maxIntervalMs: 60000,
      enabled: authOk && selectedConversation !== null,
    },
  );
```

- [ ] **Step 11: Add inline refresh indicators**

In the conversation-list header, after the closing `</View>` of `styles.header`, add:

```tsx
        {refreshing ? (
          <ActivityIndicator size="small" color="#2563eb" style={styles.refreshIndicator} />
        ) : null}
```

In the open-conversation header, after the closing `</View>` of `styles.header`, add the same block.

Add this style near `header`:

```tsx
  refreshIndicator: { paddingVertical: 6 },
```

- [ ] **Step 12: Typecheck**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`. No errors in `src/app/livechat.tsx`.

- [ ] **Step 13: Commit**

```bash
git add src/app/livechat.tsx
git commit -m "perf: cache livechat data and poll with backoff"
```

---

### Task 12: Optimistic replies in LiveChat

**Files:**
- Modify: `src/app/livechat.tsx`

- [ ] **Step 1: Replace `handleSendMessage`**

Replace the existing `handleSendMessage` with:

```tsx
  const handleSendMessage = async () => {
    const body = newMessage.trim();
    const conversationId = selectedConversation;
    if (!body || !conversationId || sending) return;
    if (agents.length === 0) {
      Alert.alert("Error", "No agents available");
      return;
    }

    const temporaryId = -Date.now();
    const optimistic: Message = {
      id: temporaryId,
      sender: "agent",
      body,
      createdAt: new Date().toISOString(),
      pending: true,
    };
    const messageKey = CACHE_KEYS.messages(conversationId);

    setNewMessage("");
    setSending(true);
    sendingRef.current = true;
    setMessages((current) => appendOptimisticReply(current, optimistic));
    mutateCached<Message[]>(
      messageKey,
      (current) => appendOptimisticReply(current ?? [], optimistic),
      CACHE_TTL.messages,
    );

    try {
      const response = await api.post(
        `/api/mobile/livechat/conversations/${conversationId}/reply`,
        {
          body,
          agentId: agents[0].id,
          clientNonce: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        },
      );
      const saved = response.data as Message;

      setMessages((current) => reconcileOptimisticReply(current, temporaryId, saved));
      mutateCached<Message[]>(
        messageKey,
        (current) => {
          const reconciled = reconcileOptimisticReply(current ?? [], temporaryId, saved);
          return reconciled.some((message) => message.id === saved.id)
            ? reconciled
            : [...reconciled, saved];
        },
        CACHE_TTL.messages,
      );
      updateConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                lastMessageId: saved.id,
                lastMessagePreview: saved.body,
                lastMessageSender: "agent",
                unreadCount: 0,
              }
            : c,
        ),
      );
      void loadConversations();
    } catch (error: any) {
      setMessages((current) => rollbackOptimisticReply(current, temporaryId));
      mutateCached<Message[]>(
        messageKey,
        (current) => rollbackOptimisticReply(current ?? [], temporaryId),
        CACHE_TTL.messages,
      );
      setNewMessage((current) => (current.length === 0 ? body : current));
      Alert.alert("Error", error.response?.data?.error || "Failed to send message");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };
```

- [ ] **Step 2: Show pending state in the message row**

In the message time `Text`, replace:

```tsx
                {new Date(item.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
```

with:

```tsx
                {item.pending
                  ? "Sending..."
                  : new Date(item.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
```

Add a pending opacity style near `messageBubble`:

```tsx
  pendingMessage: { opacity: 0.7 },
```

Add `item.pending && styles.pendingMessage` to the message bubble style array:

```tsx
            <View
              style={[
                styles.messageBubble,
                item.sender === "agent" ? styles.agentMessage : styles.visitorMessage,
                item.pending && styles.pendingMessage,
              ]}
            >
```

- [ ] **Step 3: Typecheck**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`.

- [ ] **Step 4: Commit**

```bash
git add src/app/livechat.tsx
git commit -m "perf: show replies optimistically"
```

---

### Task 13: Memoized LiveChat rows and list tuning

**Files:**
- Modify: `src/app/livechat.tsx`

- [ ] **Step 1: Add memoized row components**

After `type Message = LivechatMessage;`, add:

```tsx
const ConversationRow = React.memo(
  function ConversationRow({
    item,
    onPress,
  }: {
    item: Conversation;
    onPress: (item: Conversation) => void;
  }) {
    return (
      <TouchableOpacity style={styles.conversationItem} onPress={() => onPress(item)}>
        <View style={{ flex: 1 }}>
          <Text style={styles.conversationName}>{item.visitorName || "Unknown User"}</Text>
          {item.visitorEmail ? (
            <Text style={styles.conversationEmail}>{item.visitorEmail}</Text>
          ) : null}
          {item.status === "closed" ? <Text style={styles.closedText}>Closed</Text> : null}
          {item.muted ? <Text style={styles.mutedText}>Muted</Text> : null}
        </View>
        <View style={styles.conversationMeta}>
          {(item.unreadCount ?? 0) > 0 ? (
            <View style={styles.unreadBadge}>
              <Text style={styles.unreadBadgeText}>{item.unreadCount}</Text>
            </View>
          ) : null}
        </View>
      </TouchableOpacity>
    );
  },
  (previous, next) => previous.item === next.item,
);

const MessageBubble = React.memo(
  function MessageBubble({ item }: { item: Message }) {
    return (
      <View
        style={[
          styles.messageBubble,
          item.sender === "agent" ? styles.agentMessage : styles.visitorMessage,
          item.pending && styles.pendingMessage,
        ]}
      >
        <Text
          style={[
            styles.messageText,
            item.sender === "agent" ? styles.agentMessageText : styles.visitorMessageText,
          ]}
        >
          {item.body}
        </Text>
        <Text
          style={[
            styles.messageTime,
            item.sender === "agent" ? styles.agentMessageTime : styles.visitorMessageTime,
          ]}
        >
          {item.pending
            ? "Sending..."
            : new Date(item.createdAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
        </Text>
      </View>
    );
  },
  (previous, next) => previous.item === next.item,
);
```

- [ ] **Step 2: Add the conversation press handler**

After `reopenConversation`, add:

```tsx
  const handleConversationPress = (item: Conversation) => {
    if (item.status === "closed") {
      Alert.alert("Closed Conversation", "Do you want to reopen this conversation?", [
        { text: "Cancel", style: "cancel" },
        { text: "Reopen", onPress: () => reopenConversation(item.id) },
      ]);
    } else {
      void handleSelectConversation(item.id);
    }
  };
```

- [ ] **Step 3: Replace conversation `FlatList` rendering**

Replace the conversation `FlatList` block with:

```tsx
          <FlatList
            data={conversations}
            keyExtractor={(item) => item.id.toString()}
            renderItem={({ item }) => (
              <ConversationRow item={item} onPress={handleConversationPress} />
            )}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={7}
            updateCellsBatchingPeriod={50}
            removeClippedSubviews={Platform.OS === "android"}
            refreshing={refreshing}
            onRefresh={() => {
              void Promise.all([loadConversations(), loadAgents()]);
            }}
          />
```

- [ ] **Step 4: Replace message `FlatList` rendering**

Replace the message `FlatList` block with:

```tsx
        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={(item) => item.id.toString()}
          contentContainerStyle={styles.messagesList}
          renderItem={({ item }) => <MessageBubble item={item} />}
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          windowSize={9}
          updateCellsBatchingPeriod={50}
          removeClippedSubviews={Platform.OS === "android"}
        />
```

Remove the old `onContentSizeChange` prop. Auto-scroll is handled by the `messages.length` effect from Task 11.

- [ ] **Step 5: Typecheck**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`.

- [ ] **Step 6: Commit**

```bash
git add src/app/livechat.tsx
git commit -m "perf: memoize livechat rows"
```

---

### Task 14: Wire auth cache, logout clearing, and final verification

**Files:**
- Modify: `src/app/index.tsx`
- Modify: `src/app/livechat.tsx`

- [ ] **Step 1: Use the shared auth check on startup**

Replace `src/app/index.tsx` with:

```tsx
import { useEffect } from "react";
import { router } from "expo-router";
import { View, ActivityIndicator } from "react-native";
import { clearAllCached } from "../lib/data/cache";
import { checkLivechatAuth } from "../lib/livechat/auth";
import { routeAfterAuthentication } from "../lib/notifications/authRouting";

export default function Index() {
  useEffect(() => {
    checkAuth();
  }, []);

  const checkAuth = async () => {
    try {
      await checkLivechatAuth();
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 401 || status === 403) {
        clearAllCached();
      }
      router.replace("/login");
      return;
    }

    routeAfterAuthentication();
  };

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#040f2d" }}>
      <ActivityIndicator size="large" color="#27a343" />
    </View>
  );
}
```

- [ ] **Step 2: Clear cache on logout**

In `handleLogout`, replace:

```tsx
      await api.post("/api/mobile/livechat/auth/logout");
      if (Platform.OS === "android") {
        BackHandler.exitApp();
      }
```

with:

```tsx
      await api.post("/api/mobile/livechat/auth/logout");
      clearAllCached();
      if (Platform.OS === "android") {
        BackHandler.exitApp();
      }
```

- [ ] **Step 3: Run the full test suite**

Run:

```bash
npm test -- --runInBand
```

Expected: PASS. The previous baseline was 93 passing tests; the new cache, resource, polling, auth, push, and optimistic tests must also pass.

- [ ] **Step 4: Run TypeScript**

Run:

```bash
npx tsc --noEmit
```

Expected: only the pre-existing error in `src/components/app-tabs.web.tsx`. No new errors.

- [ ] **Step 5: Run lint**

Run:

```bash
npx expo lint
```

Expected: no new errors beyond the pre-existing baseline of 11 errors and 55 warnings. Compare touched files specifically.

- [ ] **Step 6: Commit**

```bash
git add src/app/index.tsx src/app/livechat.tsx
git commit -m "perf: clear cache on auth failure and logout"
```

---

### Task 15: Android smoke verification

**Files:**
- No code changes.

- [ ] **Step 1: Start the app**

Run:

```bash
npx expo start
```

- [ ] **Step 2: Verify cold start with no cache**

Clear app data/reinstall, open the app, sign in, and confirm LiveChat shows the full-screen spinner only until the first list arrives.

- [ ] **Step 3: Verify cached reopen**

Open Agents, Settings, and Account Settings once. Go back and reopen each. Confirm content appears immediately and only a small refresh indicator appears while data refreshes.

- [ ] **Step 4: Verify open-conversation cache**

Open a conversation with messages, go back, and reopen it. Confirm cached messages appear immediately while the latest messages refresh in the background.

- [ ] **Step 5: Verify optimistic reply**

Send a reply. Confirm it appears immediately with `Sending...`, the composer clears immediately, and the pending state is replaced by the server timestamp without a loading jump.

- [ ] **Step 6: Verify polling and resume**

Background the app for at least 30 seconds, resume, and confirm requests refresh stale data immediately. Confirm polling pauses in the background and does not burst duplicate auth or push requests on every resume.

- [ ] **Step 7: Verify logout and 401 behavior**

Sign out. Confirm local cache is cleared and reopening LiveChat requires login. Simulate an expired session if possible and confirm the app redirects to login without repeatedly hitting protected endpoints.

- [ ] **Step 8: Verify push deduplication**

Watch backend logs while app startup, resume, and LiveChat auth checks run. Confirm `POST /api/mobile/livechat/push/register` is not duplicated for the same token in one session.

- [ ] **Step 9: Build a preview APK**

Run:

```bash
bunx eas-cli build --platform android --profile preview
```

If `bunx` is unavailable, run:

```bash
npx eas-cli@latest build --platform android --profile preview
```

Expected: Android build succeeds and the APK can be installed for manual verification.

---

## Self-Review

- Spec coverage:
  - Memory-only cache with TTL, single-flight, subscriptions, invalidation, prefix invalidation, clear: Tasks 1-2.
  - Cache-first hook with loading/refreshing/error preservation: Tasks 2-3.
  - Shared auth single-flight and login/resume reuse: Tasks 5 and 14.
  - Push registration single-flight, token dedupe, `401` suspension: Task 10.
  - Foreground-only polling, 15s list/agents, 5s messages, stale resume refresh, backoff: Tasks 4 and 11.
  - Conversation list/open conversation cache-first behavior and inline refresh: Task 11.
  - Settings, account, agents cache-first behavior: Tasks 6-8.
  - Optimistic reply append, success reconciliation, failure rollback: Tasks 9 and 12.
  - Rendering memoization, stable keys, list tuning, append-only auto-scroll: Task 13.
  - Logout/401 cache clearing: Task 14.
  - Android smoke verification: Task 15.
- Placeholder scan: no `TBD`, `TODO`, `implement later`, or unspecified error-handling placeholders.
- Type consistency: `readCached`, `setCached`, `mutateCached`, `invalidateCached`, `invalidateCachedPrefix`, `clearAllCached`, `fetchCached`, `useCachedResource`, `createPollingLoop`, `usePolling`, `checkLivechatAuth`, `fetchLivechatAuth`, and `LivechatMessage` are consistently named across tasks.
