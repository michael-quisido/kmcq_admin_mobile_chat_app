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
