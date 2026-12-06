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
  const initialDataRef = useRef(initialData);
  const activeKeyRef = useRef(key);
  const activeEnabledRef = useRef(enabled);
  const mountedRef = useRef(true);
  const requestVersionRef = useRef(0);
  const [state, setState] = useState<CachedResourceState<T>>(() =>
    createCachedResourceState(readCached<T>(key), enabled, initialData),
  );

  useEffect(() => {
    fetcherRef.current = fetcher;
  }, [fetcher]);

  useEffect(() => {
    activeKeyRef.current = key;
    activeEnabledRef.current = enabled;
  }, [enabled, key]);

  useEffect(() => {
    initialDataRef.current = initialData;
  }, [initialData]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(
    async (force = true) => {
      if (!enabled || activeKeyRef.current !== key || activeEnabledRef.current !== enabled) return;

      const requestVersion = ++requestVersionRef.current;

      setState((current) => cachedResourceReducer(current, { type: "refreshStart", enabled }));

      try {
        const fetched = await fetchCached(key, fetcherRef.current, { ttlMs, force });
        if (!mountedRef.current || requestVersion !== requestVersionRef.current) return;

        const snapshot = readCached<T>(key);
        setState((current) =>
          cachedResourceReducer(current, {
            type: "success",
            value: snapshot ? snapshot.value : fetched,
            updatedAt: snapshot?.updatedAt ?? Date.now(),
          }),
        );
      } catch {
        if (!mountedRef.current || requestVersion !== requestVersionRef.current) return;
        setState((current) => cachedResourceReducer(current, { type: "error" }));
      }
    },
    [enabled, key, ttlMs],
  );

  useEffect(() => {
    requestVersionRef.current += 1;
    const snapshot = readCached<T>(key);
    setState((current) =>
      cachedResourceReducer(current, {
        type: "reset",
        snapshot,
        enabled,
        initialData: initialDataRef.current,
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

    return () => {
      requestVersionRef.current += 1;
      unsubscribe();
    };
  }, [enabled, key, refresh]);

  const refreshResource = useCallback(() => refresh(true), [refresh]);

  return { ...state, refresh: refreshResource };
}
