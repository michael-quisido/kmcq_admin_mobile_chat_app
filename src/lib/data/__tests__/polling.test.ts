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

  it("stops scheduling when stopped while task is in flight", async () => {
    let resolveTask!: (value: boolean) => void;
    const task = jest.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveTask = resolve;
        }),
    );

    const loop = createPollingLoop(task, { intervalMs: 5_000, maxIntervalMs: 60_000 }, scheduler);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(1);

    loop.stop();
    resolveTask(true);
    await Promise.resolve();
    await Promise.resolve();

    await jest.advanceTimersByTimeAsync(120_000);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("treats task rejection as failure and resets after success", async () => {
    const task = jest
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(true)
      .mockResolvedValue(true);

    const loop = createPollingLoop(task, { intervalMs: 5_000, maxIntervalMs: 60_000 }, scheduler);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(3);

    loop.stop();
  });
});
