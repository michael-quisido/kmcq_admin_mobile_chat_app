import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { router } from "expo-router";
import api from "../api";
import { notifyNewMessage } from "./alertCoordinator";
import {
  clearAllLivechatBubbles,
  ensureLivechatNotificationChannel,
} from "./livechatBubbles";
import {
  parseLivechatDeepLink,
  parseLivechatMessageData,
  parseTestNotificationData,
} from "./notificationData";
import { setPendingConversationId } from "./pendingConversation";
import type { NotificationPermission, PushTestResult } from "./push.types";

const PUSH_TOKEN_KEY = "kmcq_expo_push_token";

let authEpoch = 0;
let pushAuthEnabled = false;
let pushAuthRejected = false;
let registrationInFlight: Promise<string | null> | null = null;
let registeredToken: string | null = null;
let secureStoreQueue: Promise<void> = Promise.resolve();

function enqueueSecureStore<T>(operation: () => Promise<T>): Promise<T> {
  const result = secureStoreQueue.catch(() => undefined).then(operation);
  secureStoreQueue = result.then(() => undefined, () => undefined);
  return result;
}

export function setPushAuthEnabled(enabled: boolean): void {
  if (pushAuthEnabled !== enabled) {
    authEpoch += 1;
    registrationInFlight = null;
  }
  pushAuthEnabled = enabled;
  if (enabled) {
    pushAuthRejected = false;
  } else {
    registeredToken = null;
  }
}

export function __resetPushRegistrationStateForTests(): void {
  authEpoch = 0;
  pushAuthEnabled = false;
  pushAuthRejected = false;
  registrationInFlight = null;
  registeredToken = null;
  secureStoreQueue = Promise.resolve();
}

function getProjectId(): string | null {
  return Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? null;
}

export async function configureNotifications(): Promise<void> {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const isTest = parseTestNotificationData(notification.request.content.data);
      return {
        shouldShowBanner: isTest,
        shouldShowList: isTest,
        shouldPlaySound: isTest,
        shouldSetBadge: false,
      };
    },
  });

  if (Platform.OS !== "android") return;

  await ensureLivechatNotificationChannel();
}

export async function getNotificationPermission(): Promise<NotificationPermission> {
  try {
    const permissions = await Notifications.getPermissionsAsync();
    if (permissions.granted) return "granted";
    return permissions.canAskAgain ? "undetermined" : "denied";
  } catch {
    return "unsupported";
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return "granted";
    if (!current.canAskAgain) return "denied";

    const asked = await Notifications.requestPermissionsAsync();
    if (asked.granted) return "granted";
    return asked.canAskAgain ? "undetermined" : "denied";
  } catch {
    return "unsupported";
  }
}

function registerDeviceToken(): Promise<string | null> {
  if (registrationInFlight) return registrationInFlight;

  const registrationEpoch = authEpoch;
  const promise = performDeviceTokenRegistration(registrationEpoch).finally(() => {
    if (registrationInFlight === promise) registrationInFlight = null;
  });

  registrationInFlight = promise;
  return promise;
}

async function performDeviceTokenRegistration(registrationEpoch: number): Promise<string | null> {
  try {
    if (!Device.isDevice) return null;
    if (!pushAuthEnabled || pushAuthRejected) return null;

    if (Platform.OS === "android") {
      await ensureLivechatNotificationChannel();
    }

    let token: string;
    if (Platform.OS === "android") {
      const deviceToken = await Notifications.getDevicePushTokenAsync();
      token = deviceToken.data;
    } else {
      const projectId = getProjectId();
      if (!projectId) return null;
      const expoToken = await Notifications.getExpoPushTokenAsync({ projectId });
      token = expoToken.data;
    }

    if (registrationEpoch !== authEpoch || !pushAuthEnabled) return null;
    if (registeredToken === token) return token;
    if (!pushAuthEnabled || pushAuthRejected) return null;
    if (registrationEpoch !== authEpoch || !pushAuthEnabled) return null;

    try {
      await api.post("/api/mobile/livechat/push/register", {
        token,
        platform: Platform.OS === "android" ? "android" : "ios",
      });
      if (registrationEpoch !== authEpoch || !pushAuthEnabled) return null;
      const stored = await enqueueSecureStore(async () => {
        if (registrationEpoch !== authEpoch || !pushAuthEnabled) return false;
        await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
        return registrationEpoch === authEpoch && pushAuthEnabled;
      });
      if (!stored) return null;
      registeredToken = token;
    } catch (err: any) {
      const status = err?.response?.status;
      if ((status === 401 || status === 403) && registrationEpoch === authEpoch) {
        pushAuthRejected = true;
        setPushAuthEnabled(false);
      }
      return null;
    }

    return token;
  } catch {
    return null;
  }
}

export async function registerForPushNotifications(): Promise<string | null> {
  if (!pushAuthEnabled || pushAuthRejected) return null;
  if (!Device.isDevice) return null;
  if ((await requestNotificationPermission()) !== "granted") return null;
  return registerDeviceToken();
}

export async function registerForPushIfPermitted(): Promise<string | null> {
  if (!pushAuthEnabled || pushAuthRejected) return null;
  if ((await getNotificationPermission()) !== "granted") return null;
  return registerDeviceToken();
}

export async function unregisterForPushNotifications(explicitToken?: string): Promise<void> {
  setPushAuthEnabled(false);
  pushAuthRejected = false;

  const tokenToUnregister = await enqueueSecureStore(async () => {
    let token = explicitToken ?? null;
    try {
      if (!token) token = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
    } finally {
      try {
        await SecureStore.deleteItemAsync(PUSH_TOKEN_KEY);
      } catch {
        // Never block logout on local token cleanup.
      }
    }
    return token;
  }).catch(() => explicitToken ?? null);

  try {
    await clearAllLivechatBubbles();
  } catch {
    // Never block logout on local notification cleanup.
  }

  try {
    if (!tokenToUnregister) return;
    try {
      await api.post("/api/mobile/livechat/push/unregister", { token: tokenToUnregister });
    } catch {
      // Best effort. The server prunes tokens Expo reports as unregistered.
    }
  } catch {
    // Never block logout on push cleanup.
  }
}

export async function sendTestMobilePush(): Promise<PushTestResult> {
  const res = await api.post<PushTestResult>("/api/mobile/livechat/push/test");
  return res.data;
}

export function handleNotificationReceived(notification: Notifications.Notification): void {
  const livechat = parseLivechatMessageData(notification.request.content.data);
  if (!livechat) return;

  notifyNewMessage({
    conversationId: livechat.conversationId,
    messageId: livechat.messageId,
    sender: "visitor",
    muted: false,
  });
}

export function handleNotificationResponse(
  response: Notifications.NotificationResponse | null,
  navigate = true,
): void {
  if (!response) return;

  const data = response.notification.request.content.data;
  const livechat = parseLivechatMessageData(data);
  if (livechat) {
    setPendingConversationId(livechat.conversationId);
    if (navigate) {
      router.push({
        pathname: "/livechat",
        params: { conversationId: String(livechat.conversationId) },
      });
    }
    return;
  }

  if (navigate && parseTestNotificationData(data)) {
    router.push("/notification-sound");
  }
}

export function handleLivechatDeepLink(url: string | null, navigate = true): void {
  const conversationId = parseLivechatDeepLink(url);
  if (conversationId === null) return;

  setPendingConversationId(conversationId);
  if (navigate) {
    router.push({
      pathname: "/livechat",
      params: { conversationId: String(conversationId) },
    });
  }
}
