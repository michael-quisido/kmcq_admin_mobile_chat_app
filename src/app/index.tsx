import { useEffect } from "react";
import { router } from "expo-router";
import { View, ActivityIndicator } from "react-native";
import { clearAllCached } from "../lib/data/cache";
import { checkLivechatAuth } from "../lib/livechat/auth";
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
        if (status === 401 || status === 403) {
          clearAllCached();
        }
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
