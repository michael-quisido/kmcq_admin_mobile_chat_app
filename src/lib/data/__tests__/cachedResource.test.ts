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

  it("reset replaces prior data from a new snapshot and updates updatedAt", () => {
    const state = createCachedResourceState(undefined, true, "old");
    const reset = cachedResourceReducer(state, {
      type: "reset",
      snapshot: { value: "fresh", updatedAt: 300, stale: false },
      enabled: true,
    });

    expect(reset.data).toBe("fresh");
    expect(reset.updatedAt).toBe(300);
  });

  it("starts loading on refresh when enabled without data", () => {
    const state = createCachedResourceState<string>(undefined, true);
    const refreshing = cachedResourceReducer(state, { type: "refreshStart", enabled: true });

    expect(refreshing.isLoading).toBe(true);
    expect(refreshing.isRefreshing).toBe(false);
  });

  it("does not refresh when disabled even with data", () => {
    const state = createCachedResourceState(undefined, false, "cached");
    const refreshing = cachedResourceReducer(state, { type: "refreshStart", enabled: false });

    expect(refreshing.isRefreshing).toBe(false);
    expect(refreshing.isLoading).toBe(false);
  });

  it("keeps data undefined when there is no data at error", () => {
    const state = createCachedResourceState<string>(undefined, true);
    const failed = cachedResourceReducer(state, { type: "error" });

    expect(failed.data).toBeUndefined();
    expect(failed.error).toBe(true);
  });

  it("cancels an in-flight refresh on error while preserving data", () => {
    const state = createCachedResourceState(undefined, true, "cached");
    const refreshing = cachedResourceReducer(state, { type: "refreshStart", enabled: true });
    const failed = cachedResourceReducer(refreshing, { type: "error" });

    expect(failed.data).toBe("cached");
    expect(failed.error).toBe(true);
    expect(failed.isRefreshing).toBe(false);
  });

  it("preserves a cached null instead of falling back to initialData", () => {
    const state = createCachedResourceState<number | null>(
      { value: null, updatedAt: 100, stale: false },
      true,
      42,
    );

    expect(state.data).toBeNull();
    expect(state.updatedAt).toBe(100);
  });
});
