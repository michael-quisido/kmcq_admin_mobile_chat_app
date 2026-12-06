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
