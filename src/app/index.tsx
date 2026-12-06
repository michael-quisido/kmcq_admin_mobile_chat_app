import { useEffect } from "react";
import { router } from "expo-router";
import { View, ActivityIndicator } from "react-native";
import { clearAllCached, readCached } from "../lib/data/cache";
import { CACHE_KEYS } from "../lib/data/cacheKeys";
import { checkLivechatAuth } from "../lib/livechat/auth";
import { resolveStartupAuthFailure } from "../lib/livechat/startupAuth";
import { setPushAuthEnabled } from "../lib/notifications/push";
import { routeAfterAuthentication } from "../lib/notifications/authRouting";

export default function Index() {
  useEffect(() => {
    let cancelled = false;

    const checkAuth = async () => {
      try {
        await checkLivechatAuth();
      } catch (error: any) {
        if (cancelled) return;
        const status = error?.response?.status;
        const hasCachedAuth = Boolean(readCached(CACHE_KEYS.auth));
        if (resolveStartupAuthFailure(status, hasCachedAuth) === "login") {
          setPushAuthEnabled(false);
          clearAllCached();
          router.replace("/login");
          return;
        }

        routeAfterAuthentication();
        return;
      }

      if (cancelled) return;
      routeAfterAuthentication();
    };

    void checkAuth();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#040f2d" }}>
      <ActivityIndicator size="large" color="#27a343" />
    </View>
  );
}
