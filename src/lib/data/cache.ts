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

const MAX_ENTRIES = 64;
const MESSAGE_KEY_PREFIX = "livechat:messages:";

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

function isEvictableMessageKey(key: string): boolean {
  return key.startsWith(MESSAGE_KEY_PREFIX);
}

function evictIfNeeded(): void {
  while (entries.size > MAX_ENTRIES) {
    let oldestMessageKey: string | undefined;
    for (const key of entries.keys()) {
      if (!isEvictableMessageKey(key)) continue;
      oldestMessageKey = key;
      break;
    }

    if (!oldestMessageKey) return;

    bumpVersion(oldestMessageKey);
    entries.delete(oldestMessageKey);
    inFlight.delete(oldestMessageKey);
    notify(oldestMessageKey);
  }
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
  bumpVersion(key);
  if (entries.has(key)) entries.delete(key);
  entries.set(key, { value, updatedAt: Date.now(), ttlMs });
  evictIfNeeded();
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
