import React, { useState, useEffect } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import api from "../lib/api";
import { invalidateCached, readCached } from "../lib/data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../lib/data/cacheKeys";
import { useCachedResource } from "../lib/data/useCachedResource";

interface SettingsData {
  adminEmail?: string;
  retentionDays?: number;
  staleMinutes?: number;
  telegramChatId?: string;
  telegramConfigured?: boolean;
}

export default function SettingsScreen() {
  const cachedSettings = readCached<SettingsData>(CACHE_KEYS.settings)?.value;
  const [adminEmail, setAdminEmail] = useState(cachedSettings?.adminEmail ?? "");
  const [retentionDays, setRetentionDays] = useState(String(cachedSettings?.retentionDays ?? 30));
  const [staleMinutes, setStaleMinutes] = useState(String(cachedSettings?.staleMinutes ?? 10));
  const [telegramChatId, setTelegramChatId] = useState(cachedSettings?.telegramChatId ?? "");
  const [savedTelegramChatId, setSavedTelegramChatId] = useState(cachedSettings?.telegramChatId ?? "");
  const [telegramConfigured, setTelegramConfigured] = useState(cachedSettings?.telegramConfigured ?? true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [dirty, setDirty] = useState(false);

  const chatIdUnsaved = telegramChatId.trim() !== savedTelegramChatId.trim();
  const canTest = !testing && !chatIdUnsaved && savedTelegramChatId !== "" && telegramConfigured;

  const { data, isLoading, isRefreshing, error, refresh } = useCachedResource<SettingsData>(
    CACHE_KEYS.settings,
    async () => {
      const response = await api.get("/api/mobile/livechat/settings");
      return response.data as SettingsData;
    },
    { ttlMs: CACHE_TTL.settings },
  );

  const [syncedData, setSyncedData] = useState<SettingsData | undefined>(data);
  if (data !== syncedData) {
    setSyncedData(data);
    if (data && !dirty) {
      setAdminEmail(data.adminEmail || "");
      setRetentionDays(String(data.retentionDays || 30));
      setStaleMinutes(String(data.staleMinutes || 10));
      setTelegramChatId(data.telegramChatId || "");
      setSavedTelegramChatId(data.telegramChatId || "");
      setTelegramConfigured(data.telegramConfigured ?? true);
    }
  }

  useEffect(() => {
    if (error) Alert.alert("Error", "Failed to fetch settings");
  }, [error]);

  const save = async () => {
    setSaving(true);
    try {
      const response = await api.put("/api/mobile/livechat/settings", {
        adminEmail,
        retentionDays,
        staleMinutes,
        telegramChatId,
      });
      setSavedTelegramChatId(response.data.telegramChatId || "");
      setTelegramConfigured(response.data.telegramConfigured ?? true);
      setDirty(false);
      invalidateCached(CACHE_KEYS.settings);
      void refresh();
      Alert.alert("Success", "Settings saved successfully");
    } catch (error: any) {
      Alert.alert("Error", error.response?.data?.error || "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  const sendTestMessage = async () => {
    setTesting(true);
    try {
      const response = await api.post("/api/mobile/livechat/settings/test-telegram");
      Alert.alert("Success", "Test message sent. Check the chat.");
    } catch (error: any) {
      Alert.alert("Error", error.response?.data?.error || "Couldn't send the test message.");
    } finally {
      setTesting(false);
    }
  };

  if (isLoading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#2563eb" />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => { if (router.canGoBack()) router.back(); else router.replace("/"); }} style={styles.headerButton}>
          <Text style={styles.backText}>←</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>LiveChat Settings</Text>
        {isRefreshing ? (
          <View style={styles.headerButton}>
            <ActivityIndicator size="small" color="#fff" />
          </View>
        ) : (
          <View style={styles.headerButton} />
        )}
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <ScrollView
          contentContainerStyle={styles.scrollContainer}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        >
          <View style={styles.section}>
            <Text style={styles.label}>Admin alert email</Text>
            <TextInput
              style={styles.input}
              value={adminEmail}
              onChangeText={(text) => {
                setDirty(true);
                setAdminEmail(text);
              }}
              placeholder="Email"
              keyboardType="email-address"
              autoCapitalize="none"
            />
            <Text style={styles.hint}>New visitor messages are emailed here. Phase 2 replies happen in this console.</Text>

            <Text style={styles.label}>Retention days</Text>
            <TextInput
              style={styles.input}
              value={retentionDays}
              onChangeText={(text) => {
                setDirty(true);
                setRetentionDays(text);
              }}
              placeholder="30"
              keyboardType="number-pad"
            />
            <Text style={styles.hint}>Between 1 and 3650. Conversations are kept for this long; nothing is deleted automatically.</Text>

            <Text style={styles.label}>Stale after (minutes)</Text>
            <TextInput
              style={styles.input}
              value={staleMinutes}
              onChangeText={(text) => {
                setDirty(true);
                setStaleMinutes(text);
              }}
              placeholder="10"
              keyboardType="number-pad"
            />
            <Text style={styles.hint}>Between 1 and 1440. A conversation quiet for this long is flagged in the inbox and shown to the visitor as still there.</Text>

            <Text style={styles.label}>Telegram chat ID</Text>
            <TextInput
              style={styles.input}
              value={telegramChatId}
              onChangeText={(text) => {
                setDirty(true);
                setTelegramChatId(text);
              }}
              placeholder="Chat ID"
              keyboardType="numbers-and-punctuation"
            />
            <Text style={styles.hint}>Unanswered chats are also pushed here. Create a bot with @BotFather, send it a message, then read the chat ID from getUpdates. Leave blank to turn this off.</Text>
            {!telegramConfigured && <Text style={styles.hint}>Notifications are not active: the LIVE_CHAT_TELEGRAM_BOT_TOKEN environment variable is not set on the server.</Text>}

            <TouchableOpacity
              style={[styles.testButton, !canTest && styles.buttonDisabled]}
              onPress={sendTestMessage}
              disabled={!canTest}
            >
              <Text style={styles.testButtonText}>{testing ? "Sending..." : "Send test message"}</Text>
            </TouchableOpacity>
            {chatIdUnsaved && <Text style={styles.hint}>Testing uses the chat ID the server has saved. Save your change first.</Text>}
            {!chatIdUnsaved && savedTelegramChatId === "" && <Text style={styles.hint}>Set a chat ID and save it before testing.</Text>}
            {!chatIdUnsaved && savedTelegramChatId !== "" && !telegramConfigured && (
              <Text style={styles.hint}>Set LIVE_CHAT_TELEGRAM_BOT_TOKEN on the server, then restart the app, before testing.</Text>
            )}

            <TouchableOpacity style={styles.saveButton} onPress={save} disabled={saving}>
              <Text style={styles.saveButtonText}>{saving ? "Saving..." : "Save"}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={[styles.saveButton, { backgroundColor: "#1f2937", marginTop: 10 }]} onPress={() => router.push("/notification-sound")}>
              <Text style={styles.saveButtonText}>Notification sound</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f5f5f5",
  },
  flex: { flex: 1 },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#f5f5f5",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 15,
    backgroundColor: "#040f2d",
  },
  headerButton: {
    minWidth: 60,
    alignItems: "center",
  },
  backText: {
    color: "white",
    fontSize: 20,
    fontWeight: "bold",
  },
  headerTitle: {
    color: "white",
    fontSize: 18,
    fontWeight: "bold",
    flex: 1,
    textAlign: "center",
  },
  scrollContainer: {
    padding: 10,
    paddingBottom: 24,
  },
  section: {
    backgroundColor: "white",
    padding: 15,
    borderRadius: 8,
  },
  label: {
    fontSize: 14,
    fontWeight: "600",
    color: "#333",
    marginBottom: 8,
    marginTop: 10,
  },
  input: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    padding: 12,
    fontSize: 16,
    marginBottom: 10,
  },
  testButton: {
    backgroundColor: "#f0f0f0",
    padding: 12,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 10,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  testButtonText: {
    fontSize: 14,
    color: "#333",
  },
  hint: {
    fontSize: 12,
    color: "#666",
    marginTop: 5,
    fontStyle: "italic",
  },
  saveButton: {
    backgroundColor: "#040f2d",
    padding: 15,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 20,
  },
  saveButtonText: {
    color: "white",
    fontSize: 16,
    fontWeight: "600",
  },
});
