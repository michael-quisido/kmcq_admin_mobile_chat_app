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
