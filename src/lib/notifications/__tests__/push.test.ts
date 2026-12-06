import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    expoConfig: { extra: { eas: { projectId: "test-project-id" } } },
    easConfig: null,
  },
}));
let mockIsDevice = true;
jest.mock("expo-device", () => ({
  get isDevice() {
    return mockIsDevice;
  },
}));
jest.mock("expo-notifications", () => ({
  PermissionStatus: { GRANTED: "granted" },
  AndroidImportance: { HIGH: 6 },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  getDevicePushTokenAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
  addPushTokenListener: jest.fn(),
}));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("../alertCoordinator", () => ({ notifyNewMessage: jest.fn() }));
jest.mock("../livechatBubbles", () => ({
  clearAllLivechatBubbles: jest.fn(async () => undefined),
  clearLivechatConversationBubble: jest.fn(async () => undefined),
  ensureLivechatNotificationChannel: jest.fn(async () => undefined),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock("../../api", () => ({ __esModule: true, default: { post: jest.fn() } }));

import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { router } from "expo-router";
import api from "../../api";
import { notifyNewMessage } from "../alertCoordinator";
import {
  clearAllLivechatBubbles,
  ensureLivechatNotificationChannel,
} from "../livechatBubbles";
import { consumePendingConversationId } from "../pendingConversation";
import {
  __resetPushRegistrationStateForTests,
  configureNotifications,
  getNotificationPermission,
  handleLivechatDeepLink,
  handleNotificationReceived,
  handleNotificationResponse,
  registerForPushIfPermitted,
  registerForPushNotifications,
  requestNotificationPermission,
  sendTestMobilePush,
  setPushAuthEnabled,
  unregisterForPushNotifications,
} from "../push";

const getPermissions = jest.mocked(Notifications.getPermissionsAsync);
const requestPermissions = jest.mocked(Notifications.requestPermissionsAsync);
const getToken = jest.mocked(Notifications.getExpoPushTokenAsync);
const getDeviceToken = jest.mocked(Notifications.getDevicePushTokenAsync);
const setHandler = jest.mocked(Notifications.setNotificationHandler);
const setChannel = jest.mocked(Notifications.setNotificationChannelAsync);
const setItem = jest.mocked(SecureStore.setItemAsync);
const getItem = jest.mocked(SecureStore.getItemAsync);
const deleteItem = jest.mocked(SecureStore.deleteItemAsync);
const post = jest.mocked(api.post);
const push = jest.mocked(router.push);
const alert = jest.mocked(notifyNewMessage);
const clearBubbles = jest.mocked(clearAllLivechatBubbles);
const ensureChannel = jest.mocked(ensureLivechatNotificationChannel);
const constants = Constants as unknown as { expoConfig: unknown; easConfig: unknown };

beforeEach(() => {
  jest.clearAllMocks();
  __resetPushRegistrationStateForTests();
  setPushAuthEnabled(true);
  consumePendingConversationId();
  constants.expoConfig = { extra: { eas: { projectId: "test-project-id" } } };
  constants.easConfig = null;
  mockIsDevice = true;
  getPermissions.mockResolvedValue({ granted: true, status: "granted" } as never);
  requestPermissions.mockResolvedValue({ granted: true, status: "granted" } as never);
  getToken.mockResolvedValue({ data: "ExponentPushToken[unit]" } as never);
  getDeviceToken.mockResolvedValue({ type: "android", data: "fcm-native-token" } as never);
  post.mockResolvedValue({ data: { ok: true } } as never);
});

describe("notification permission", () => {
  it("reports an existing grant without prompting", async () => {
    await expect(getNotificationPermission()).resolves.toBe("granted");
    expect(requestPermissions).not.toHaveBeenCalled();
  });

  it("reports denied when the OS will not ask again", async () => {
    getPermissions.mockResolvedValueOnce({
      granted: false,
      status: "denied",
      canAskAgain: false,
    } as never);
    await expect(getNotificationPermission()).resolves.toBe("denied");
  });

  it("requests permission and returns the result", async () => {
    getPermissions.mockResolvedValueOnce({
      granted: false,
      status: "undetermined",
      canAskAgain: true,
    } as never);
    requestPermissions.mockResolvedValueOnce({
      granted: true,
      status: "granted",
      canAskAgain: true,
    } as never);
    await expect(requestNotificationPermission()).resolves.toBe("granted");
    expect(requestPermissions).toHaveBeenCalledTimes(1);
  });
});

describe("registerForPushNotifications", () => {
  it("does not register tokens before authentication is enabled", async () => {
    setPushAuthEnabled(false);

    await expect(registerForPushNotifications()).resolves.toBeNull();
    expect(requestPermissions).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("returns null on a simulator without prompting or requesting a token", async () => {
    mockIsDevice = false;
    await expect(registerForPushNotifications()).resolves.toBeNull();
    expect(getPermissions).not.toHaveBeenCalled();
    expect(requestPermissions).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("returns null when permission is denied", async () => {
    getPermissions.mockResolvedValueOnce({
      granted: false,
      status: "denied",
      canAskAgain: false,
    } as never);
    await expect(registerForPushNotifications()).resolves.toBeNull();
    expect(requestPermissions).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it("registers the token with the server", async () => {
    await expect(registerForPushNotifications()).resolves.toBe("ExponentPushToken[unit]");
    expect(getToken).toHaveBeenCalledWith({ projectId: "test-project-id" });
    expect(post).toHaveBeenCalledWith("/api/mobile/livechat/push/register", {
      token: "ExponentPushToken[unit]",
      platform: "ios",
    });
    expect(setItem).toHaveBeenCalledWith("kmcq_expo_push_token", "ExponentPushToken[unit]");
  });

  it("registers the native FCM token on Android", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    try {
      await expect(registerForPushNotifications()).resolves.toBe("fcm-native-token");
    } finally {
      platform.restore();
    }

    expect(getDeviceToken).toHaveBeenCalledTimes(1);
    expect(getToken).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith("/api/mobile/livechat/push/register", {
      token: "fcm-native-token",
      platform: "android",
    });
    expect(setItem).toHaveBeenCalledWith("kmcq_expo_push_token", "fcm-native-token");
  });

  it("registers Android without requiring an EAS project ID", async () => {
    constants.expoConfig = { extra: {} };
    constants.easConfig = null;
    const platform = jest.replaceProperty(Platform, "OS", "android");
    try {
      await expect(registerForPushNotifications()).resolves.toBe("fcm-native-token");
    } finally {
      platform.restore();
    }
  });

  it("returns null if server registration fails", async () => {
    post.mockRejectedValueOnce(new Error("offline"));
    await expect(registerForPushNotifications()).resolves.toBeNull();
  });

  it("returns null when the EAS project ID is missing", async () => {
    constants.expoConfig = { extra: {} };
    constants.easConfig = null;
    await expect(registerForPushNotifications()).resolves.toBeNull();
    expect(getToken).not.toHaveBeenCalled();
  });
});

describe("registerForPushIfPermitted", () => {
  it("never prompts when permission was already denied", async () => {
    getPermissions.mockResolvedValueOnce({
      granted: false,
      status: "denied",
      canAskAgain: false,
    } as never);
    await expect(registerForPushIfPermitted()).resolves.toBeNull();
    expect(requestPermissions).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it("registers silently when permission is already granted", async () => {
    await expect(registerForPushIfPermitted()).resolves.toBe("ExponentPushToken[unit]");
    expect(requestPermissions).not.toHaveBeenCalled();
    expect(getToken).toHaveBeenCalledTimes(1);
  });
});

describe("push registration deduplication", () => {
  it("shares one registration request for concurrent callers", async () => {
    let resolvePost!: (value: { data: { ok: boolean } }) => void;
    post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        }) as never,
    );

    const first = registerForPushIfPermitted();
    const second = registerForPushIfPermitted();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(post).toHaveBeenCalledTimes(1);
    resolvePost({ data: { ok: true } });

    await expect(Promise.all([first, second])).resolves.toEqual([
      "ExponentPushToken[unit]",
      "ExponentPushToken[unit]",
    ]);
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("skips registering the same token twice", async () => {
    await expect(registerForPushNotifications()).resolves.toBe("ExponentPushToken[unit]");
    post.mockClear();
    getToken.mockClear();

    await expect(registerForPushNotifications()).resolves.toBe("ExponentPushToken[unit]");

    expect(getToken).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("stops retrying after 401 until auth is enabled again", async () => {
    post.mockRejectedValueOnce({ response: { status: 401 } });

    await expect(registerForPushIfPermitted()).resolves.toBeNull();
    await expect(registerForPushIfPermitted()).resolves.toBeNull();
    expect(post).toHaveBeenCalledTimes(1);

    setPushAuthEnabled(true);

    await expect(registerForPushIfPermitted()).resolves.toBe("ExponentPushToken[unit]");
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("does not store a token after logout during an in-flight registration", async () => {
    let resolvePost!: (value: { data: { ok: boolean } }) => void;
    post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        }) as never,
    );

    const pending = registerForPushIfPermitted();
    await new Promise((resolve) => setTimeout(resolve, 0));

    await unregisterForPushNotifications();
    setItem.mockClear();
    post.mockClear();

    resolvePost({ data: { ok: true } });
    await expect(pending).resolves.toBeNull();
    expect(setItem).not.toHaveBeenCalled();

    setPushAuthEnabled(true);
    await expect(registerForPushIfPermitted()).resolves.toBe("ExponentPushToken[unit]");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("re-registers the same token after disable and re-enable", async () => {
    await expect(registerForPushNotifications()).resolves.toBe("ExponentPushToken[unit]");
    post.mockClear();

    setPushAuthEnabled(false);
    setPushAuthEnabled(true);

    await expect(registerForPushNotifications()).resolves.toBe("ExponentPushToken[unit]");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/api/mobile/livechat/push/register", {
      token: "ExponentPushToken[unit]",
      platform: "ios",
    });
  });

  it("ignores a stale 401 from a previous auth session", async () => {
    let rejectOld!: (reason?: unknown) => void;
    let resolveNew!: (value: { data: { ok: boolean } }) => void;
    post
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectOld = reject;
          }) as never,
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNew = resolve;
          }) as never,
      );

    const oldRegistration = registerForPushIfPermitted();
    await new Promise((resolve) => setTimeout(resolve, 0));

    setPushAuthEnabled(false);
    setPushAuthEnabled(true);
    const newRegistration = registerForPushIfPermitted();
    await new Promise((resolve) => setTimeout(resolve, 0));

    rejectOld({ response: { status: 401 } });
    await expect(oldRegistration).resolves.toBeNull();

    resolveNew({ data: { ok: true } });
    await expect(newRegistration).resolves.toBe("ExponentPushToken[unit]");

    post.mockClear();
    await expect(registerForPushIfPermitted()).resolves.toBe("ExponentPushToken[unit]");
    expect(post).not.toHaveBeenCalled();
  });

  it("does not let a stale setItem clobber a new session token", async () => {
    let resolveOldSetItem!: () => void;
    getToken
      .mockResolvedValueOnce({ data: "old-token" } as never)
      .mockResolvedValueOnce({ data: "new-token" } as never);
    setItem
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveOldSetItem = resolve;
          }) as never,
      )
      .mockResolvedValue(undefined as never);

    const oldRegistration = registerForPushIfPermitted();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenLastCalledWith("kmcq_expo_push_token", "old-token");

    const logout = unregisterForPushNotifications();
    setPushAuthEnabled(true);
    const newRegistration = registerForPushIfPermitted();
    await new Promise((resolve) => setTimeout(resolve, 0));

    resolveOldSetItem();
    await expect(oldRegistration).resolves.toBeNull();
    await logout;
    await expect(newRegistration).resolves.toBe("new-token");

    expect(setItem.mock.calls.map((call) => call[1])).toEqual(["old-token", "new-token"]);
    const newWriteOrder = setItem.mock.invocationCallOrder[1];
    expect(deleteItem).toHaveBeenCalled();
    deleteItem.mock.invocationCallOrder.forEach((order) => {
      expect(order).toBeLessThan(newWriteOrder);
    });
  });
});

describe("unregisterForPushNotifications", () => {
  it("posts the token and swallows failures", async () => {
    await unregisterForPushNotifications("ExponentPushToken[unit]");
    expect(post).toHaveBeenCalledWith("/api/mobile/livechat/push/unregister", {
      token: "ExponentPushToken[unit]",
    });
    post.mockRejectedValueOnce(new Error("offline"));
    await expect(unregisterForPushNotifications("ExponentPushToken[unit]")).resolves.toBeUndefined();
    expect(clearBubbles).toHaveBeenCalledTimes(2);
  });

  it("uses the stored token when none is passed", async () => {
    getItem.mockResolvedValueOnce("ExponentPushToken[stored]" as never);

    await unregisterForPushNotifications();

    expect(getItem).toHaveBeenCalledWith("kmcq_expo_push_token");
    expect(post).toHaveBeenCalledWith("/api/mobile/livechat/push/unregister", {
      token: "ExponentPushToken[stored]",
    });
    expect(deleteItem).toHaveBeenCalledWith("kmcq_expo_push_token");
    expect(clearBubbles).toHaveBeenCalledTimes(1);
  });

  it("clears local bubbles even when no token is stored", async () => {
    await unregisterForPushNotifications();

    expect(post).not.toHaveBeenCalled();
    expect(clearBubbles).toHaveBeenCalledTimes(1);
  });
});

describe("sendTestMobilePush", () => {
  it("returns the server result", async () => {
    post.mockResolvedValueOnce({ data: { sent: 1, failed: 0, tokens: 1 } } as never);
    await expect(sendTestMobilePush()).resolves.toEqual({ sent: 1, failed: 0, tokens: 1 });
  });
});

describe("configureNotifications", () => {
  it("suppresses real messages in the foreground and shows tests", async () => {
    await configureNotifications();
    expect(setHandler).toHaveBeenCalledTimes(1);
    const handler = setHandler.mock.calls[0][0] as {
      handleNotification: (notification: unknown) => Promise<{
        shouldShowBanner: boolean;
        shouldShowList: boolean;
        shouldPlaySound: boolean;
        shouldSetBadge: boolean;
      }>;
    };

    const livechat = {
      request: { content: { data: { type: "livechat_message", conversationId: 42, messageId: 99 } } },
    };
    await expect(handler.handleNotification(livechat)).resolves.toEqual({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: false,
      shouldSetBadge: false,
    });

    const test = { request: { content: { data: { type: "test" } } } };
    await expect(handler.handleNotification(test)).resolves.toEqual({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    });
  });

  it("leaves Android livechat channel ownership to the native module", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    try {
      await configureNotifications();
    } finally {
      platform.restore();
    }

    expect(ensureChannel).toHaveBeenCalledTimes(1);
    expect(setChannel).not.toHaveBeenCalled();
    expect(Platform.OS).toBe("ios");
  });
});

describe("handleNotificationResponse", () => {
  it("stores the conversation and routes to it on a live tap", () => {
    handleNotificationResponse({
      notification: {
        request: {
          content: {
            data: { type: "livechat_message", conversationId: 42, messageId: 99 },
          },
        },
      },
    } as never);

    expect(consumePendingConversationId()).toBe(42);
    expect(push).toHaveBeenCalledWith({
      pathname: "/livechat",
      params: { conversationId: "42" },
    });
  });

  it("ignores malformed and unrelated data", () => {
    handleNotificationResponse({
      notification: { request: { content: { data: { type: "livechat_message", conversationId: "42" } } } },
    } as never);
    handleNotificationResponse(null);

    expect(consumePendingConversationId()).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it("routes a test notification to the notification sound screen", () => {
    handleNotificationResponse({
      notification: { request: { content: { data: { type: "test" } } } },
    } as never);

    expect(push).toHaveBeenCalledWith("/notification-sound");
    expect(consumePendingConversationId()).toBeNull();
  });

  it("stores a livechat conversation without navigating when navigate is false", () => {
    handleNotificationResponse(
      {
        notification: {
          request: {
            content: {
              data: { type: "livechat_message", conversationId: 42, messageId: 99 },
            },
          },
        },
      } as never,
      false,
    );

    expect(consumePendingConversationId()).toBe(42);
    expect(push).not.toHaveBeenCalled();
  });
});

describe("handleNotificationReceived", () => {
  it("forwards a valid foreground message to the coordinator", () => {
    handleNotificationReceived({
      request: { content: { data: { type: "livechat_message", conversationId: 42, messageId: 99 } } },
    } as never);

    expect(alert).toHaveBeenCalledWith({
      conversationId: 42,
      messageId: 99,
      sender: "visitor",
      muted: false,
    });
  });
});

describe("handleLivechatDeepLink", () => {
  it("stores and routes to a conversation from a bubble link", () => {
    handleLivechatDeepLink("kmcqadminmobilechatapp://livechat?conversationId=42");

    expect(consumePendingConversationId()).toBe(42);
    expect(push).toHaveBeenCalledWith({
      pathname: "/livechat",
      params: { conversationId: "42" },
    });
  });

  it("stores without navigating during cold start", () => {
    handleLivechatDeepLink("kmcqadminmobilechatapp://livechat?conversationId=42", false);

    expect(consumePendingConversationId()).toBe(42);
    expect(push).not.toHaveBeenCalled();
  });

  it("ignores unrelated URLs", () => {
    handleLivechatDeepLink("kmcqadminmobilechatapp://settings");
    handleLivechatDeepLink(null);

    expect(consumePendingConversationId()).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });
});
