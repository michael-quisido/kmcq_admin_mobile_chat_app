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
    expect(reconcileOptimisticReply([saved, pending], -1, { ...saved, id: 11 })).toEqual([
      saved,
      { ...saved, id: 11, pending: false },
    ]);
  });

  it("removes a pending message on failure", () => {
    expect(rollbackOptimisticReply([saved, pending], -1)).toEqual([saved]);
  });

  it("keeps pending messages when a background refresh merges server data", () => {
    expect(mergeServerMessages([saved], [pending])).toEqual([saved, pending]);
  });

  it("reconciles when the temporary id is absent by appending the saved message", () => {
    expect(reconcileOptimisticReply([saved], -1, { ...saved, id: 11 })).toEqual([
      saved,
      { ...saved, id: 11, pending: false },
    ]);
  });

  it("reconciles when the temporary id is absent and saved id already exists leaves the list unchanged", () => {
    const existing = [saved];
    expect(reconcileOptimisticReply(existing, -1, saved)).toBe(existing);
  });

  it("reconciles when the temporary id is present and saved id already exists removes the temporary message without duplicating", () => {
    expect(reconcileOptimisticReply([saved, pending], -1, saved)).toEqual([saved]);
  });

  it("rolls back when the temporary id is absent leaves the list unchanged", () => {
    const existing = [saved];
    expect(rollbackOptimisticReply(existing, -1)).toBe(existing);
  });
});
