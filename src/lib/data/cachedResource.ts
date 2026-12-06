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
  const data = snapshot ? snapshot.value : initialData;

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
        isRefreshing: action.enabled && state.data !== undefined,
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
