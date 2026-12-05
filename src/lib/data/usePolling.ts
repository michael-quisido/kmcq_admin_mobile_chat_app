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

  useEffect(() => {
    taskRef.current = task;
  }, [task]);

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
