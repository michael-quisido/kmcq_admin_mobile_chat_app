import React, { useEffect, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, FlatList, ActivityIndicator, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import api from "../lib/api";
import { mutateCached } from "../lib/data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../lib/data/cacheKeys";
import { useCachedResource } from "../lib/data/useCachedResource";

interface Agent {
  id: number;
  name: string;
  email: string | null;
  status: "online" | "offline";
  createdAt: string;
}

export default function AgentsScreen() {
  const fetchAgents = async (): Promise<Agent[]> => {
    const response = await api.get("/api/mobile/livechat/agents");
    return Array.isArray(response.data) ? response.data : [];
  };

  const { data, isLoading, isRefreshing, error, refresh } = useCachedResource<Agent[]>(
    CACHE_KEYS.agents,
    fetchAgents,
    { ttlMs: CACHE_TTL.agents },
  );
  const agents = data ?? [];
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (error) Alert.alert("Error", "Failed to fetch agents");
  }, [error]);

  const updateAgents = (updater: (current: Agent[]) => Agent[]) => {
    mutateCached<Agent[]>(
      CACHE_KEYS.agents,
      (current) => updater(current ?? []),
      CACHE_TTL.agents,
    );
  };

  const addAgent = async () => {
    if (!name.trim()) {
      Alert.alert("Error", "Name is required");
      return;
    }
    setAdding(true);
    try {
      const response = await api.post("/api/mobile/livechat/agents", { name: name.trim(), email: email.trim() || null });
      updateAgents((current) => [...current, response.data as Agent]);
      setName("");
      setEmail("");
      Alert.alert("Success", "Agent added successfully");
    } catch (error: any) {
      Alert.alert("Error", error.response?.data?.error || "Failed to add agent");
    } finally {
      setAdding(false);
    }
  };

  const toggleStatus = async (agent: Agent) => {
    const newStatus = agent.status === "online" ? "offline" : "online";
    try {
      const response = await api.patch(`/api/mobile/livechat/agents/${agent.id}`, { status: newStatus });
      updateAgents((current) =>
        current.map((a) => (a.id === agent.id ? (response.data as Agent) : a)),
      );
    } catch (error: any) {
      Alert.alert("Error", error.response?.data?.error || "Failed to update status");
    }
  };

  const deleteAgent = async (agent: Agent) => {
    Alert.alert("Delete Agent", `Are you sure you want to delete ${agent.name}?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          try {
            await api.delete(`/api/mobile/livechat/agents/${agent.id}`);
            updateAgents((current) => current.filter((a) => a.id !== agent.id));
          } catch (error: any) {
            Alert.alert("Error", error.response?.data?.error || "Failed to delete agent");
          }
        },
      },
    ]);
  };

  const editAgent = async (agent: Agent) => {
    Alert.prompt(
      "Edit Agent",
      "Enter new name",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Save",
          onPress: async (newName) => {
            if (!newName?.trim()) return;
            try {
              const response = await api.patch(`/api/mobile/livechat/agents/${agent.id}`, { name: newName.trim() });
              updateAgents((current) =>
                current.map((a) => (a.id === agent.id ? (response.data as Agent) : a)),
              );
            } catch (error: any) {
              Alert.alert("Error", error.response?.data?.error || "Failed to update agent");
            }
          },
        },
      ],
      "plain-text",
      agent.name
    );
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
        <Text style={styles.headerTitle}>Agents</Text>
        {isRefreshing ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <View style={styles.headerButton} />
        )}
      </View>

      <View style={styles.addSection}>
        <Text style={styles.sectionTitle}>Add Agent</Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder="Full name"
        />
        <TextInput
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          placeholder="Email"
          keyboardType="email-address"
          autoCapitalize="none"
        />
        <TouchableOpacity style={styles.addButton} onPress={addAgent} disabled={adding}>
          <Text style={styles.addButtonText}>{adding ? "Adding..." : "Add Agent"}</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={agents}
        keyExtractor={(item) => item.id.toString()}
        contentContainerStyle={styles.listContainer}
        refreshing={isRefreshing}
        onRefresh={refresh}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        updateCellsBatchingPeriod={50}
        removeClippedSubviews={Platform.OS === "android"}
        renderItem={({ item }) => (
          <View style={styles.agentRow}>
            <View style={styles.agentInfo}>
              <Text style={styles.agentName}>{item.name}</Text>
              <Text style={styles.agentEmail}>{item.email || "-"}</Text>
              <Text style={[styles.agentStatus, item.status === "online" ? styles.statusOnline : styles.statusOffline]}>
                {item.status === "online" ? "Online" : "Offline"}
              </Text>
            </View>
            <View style={styles.actions}>
              <TouchableOpacity style={styles.actionButton} onPress={() => toggleStatus(item)}>
                <Text style={styles.actionText}>{item.status === "online" ? "Set Offline" : "Set Online"}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.actionButton} onPress={() => editAgent(item)}>
                <Text style={styles.actionText}>Edit</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.actionButton, styles.deleteButton]} onPress={() => deleteAgent(item)}>
                <Text style={[styles.actionText, styles.deleteText]}>Delete</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
        ListEmptyComponent={<Text style={styles.emptyText}>No agents yet</Text>}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f5f5f5",
  },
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
  addSection: {
    backgroundColor: "white",
    padding: 15,
    margin: 10,
    borderRadius: 8,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "bold",
    marginBottom: 10,
  },
  input: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    padding: 10,
    marginBottom: 10,
    fontSize: 14,
  },
  addButton: {
    backgroundColor: "#040f2d",
    padding: 12,
    borderRadius: 8,
    alignItems: "center",
  },
  addButtonText: {
    color: "white",
    fontWeight: "600",
  },
  listContainer: {
    padding: 10,
  },
  agentRow: {
    backgroundColor: "white",
    padding: 15,
    marginBottom: 10,
    borderRadius: 8,
  },
  agentInfo: {
    marginBottom: 10,
  },
  agentName: {
    fontSize: 16,
    fontWeight: "bold",
  },
  agentEmail: {
    fontSize: 14,
    color: "#666",
    marginTop: 2,
  },
  agentStatus: {
    fontSize: 12,
    fontWeight: "600",
    marginTop: 4,
  },
  statusOnline: {
    color: "#27a343",
  },
  statusOffline: {
    color: "#666",
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  actionButton: {
    backgroundColor: "#f0f0f0",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  actionText: {
    fontSize: 12,
    color: "#333",
  },
  deleteButton: {
    backgroundColor: "#fee",
  },
  deleteText: {
    color: "#d33",
  },
  emptyText: {
    textAlign: "center",
    marginTop: 50,
    color: "#666",
  },
});
