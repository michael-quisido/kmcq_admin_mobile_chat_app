import { useEffect } from "react";
import { router } from "expo-router";
import { View, ActivityIndicator } from "react-native";
import { clearAllCached } from "../lib/data/cache";
import { checkLivechatAuth } from "../lib/livechat/auth";
import { setPushAuthEnabled } from "../lib/notifications/push";
import { routeAfterAuthentication } from "../lib/notifications/authRouting";

export default function Index() {
  useEffect(() => {
    let cancelled = false;

    const checkAuth = async () => {
      try {
        await checkLivechatAuth();
      } catch {
        if (cancelled) return;
        setPushAuthEnabled(false);
        clearAllCached();
        router.replace("/login");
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
