import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  View,
  Text,
  FlatList,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Modal,
  AppState,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { router, useLocalSearchParams, useFocusEffect } from "expo-router";
import api from "../lib/api";
import { Conversation, fetchConversations } from "../lib/livechat/conversations";
import { notifyNewMessage, seedConversation } from "../lib/notifications/alertCoordinator";
import { consumePendingConversationId, clearPendingConversationId } from "../lib/notifications/pendingConversation";
import {
  registerForPushIfPermitted,
  setPushAuthEnabled,
  unregisterForPushNotifications,
} from "../lib/notifications/push";
import { clearLivechatConversationBubble } from "../lib/notifications/livechatBubbles";
import { clearAllCached, mutateCached, readCached, setCached } from "../lib/data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../lib/data/cacheKeys";
import { usePolling } from "../lib/data/usePolling";
import { checkLivechatAuth } from "../lib/livechat/auth";
import {
  appendOptimisticReply,
  mergeServerMessages,
  reconcileOptimisticReply,
  rollbackOptimisticReply,
  type LivechatMessage,
} from "../lib/livechat/replyOptimistic";

type Message = LivechatMessage;

const ConversationRow = React.memo(
  function ConversationRow({
    item,
    onPress,
  }: {
    item: Conversation;
    onPress: (item: Conversation) => void;
  }) {
    return (
      <TouchableOpacity style={styles.conversationItem} onPress={() => onPress(item)}>
        <View style={{ flex: 1 }}>
          <Text style={styles.conversationName}>{item.visitorName || "Unknown User"}</Text>
          {item.visitorEmail ? (
            <Text style={styles.conversationEmail}>{item.visitorEmail}</Text>
          ) : null}
          {item.status === "closed" ? <Text style={styles.closedText}>Closed</Text> : null}
          {item.muted ? <Text style={styles.mutedText}>Muted</Text> : null}
        </View>
        <View style={styles.conversationMeta}>
          {(item.unreadCount ?? 0) > 0 ? (
            <View style={styles.unreadBadge}>
              <Text style={styles.unreadBadgeText}>{item.unreadCount}</Text>
            </View>
          ) : null}
        </View>
      </TouchableOpacity>
    );
  },
  (previous, next) => previous.item === next.item,
);

const MessageBubble = React.memo(
  function MessageBubble({ item }: { item: Message }) {
    return (
      <View
        style={[
          styles.messageBubble,
          item.sender === "agent" ? styles.agentMessage : styles.visitorMessage,
          item.pending && styles.pendingMessage,
        ]}
      >
        <Text
          style={[
            styles.messageText,
            item.sender === "agent" ? styles.agentMessageText : styles.visitorMessageText,
          ]}
        >
          {item.body}
        </Text>
        <Text
          style={[
            styles.messageTime,
            item.sender === "agent" ? styles.agentMessageTime : styles.visitorMessageTime,
          ]}
        >
          {item.pending
            ? "Sending..."
            : new Date(item.createdAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
        </Text>
      </View>
    );
  },
  (previous, next) => previous.item === next.item,
);

export default function LiveChatScreen() {
  const insets = useSafeAreaInsets();
  const [conversations, setConversations] = useState<Conversation[]>(
    () => readCached<Conversation[]>(CACHE_KEYS.conversations)?.value ?? [],
  );
  const [selectedConversation, setSelectedConversation] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [newMessage, setNewMessage] = useState("");
  const [loading, setLoading] = useState(
    () => !readCached<Conversation[]>(CACHE_KEYS.conversations),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [conversationsError, setConversationsError] = useState(false);
  const [authOk, setAuthOk] = useState(false);
  const [sending, setSending] = useState(false);
  const [agents, setAgents] = useState<any[]>(
    () => readCached<any[]>(CACHE_KEYS.agents)?.value ?? [],
  );
  const [menuVisible, setMenuVisible] = useState(false);
  const flatListRef = useRef<FlatList>(null);
  const lastMessageCountRef = useRef(0);
  const scrollToEndRequestedRef = useRef(false);
  const handleConversationPressRef = useRef<(item: Conversation) => void>(() => {});
  const lastMessageIdRef = useRef<number>(0);
  const firstConversationLoadRef = useRef(true);
  const firstMessageLoadRef = useRef(true);
  const conversationsRef = useRef<Conversation[]>([]);
  const selectedConversationRef = useRef<number | null>(null);
  const handledParamRef = useRef<string | null>(null);
  const conversationsVersionRef = useRef(0);
  const mountedRef = useRef(true);
  const authenticatedRef = useRef(false);
  const logoutStartedRef = useRef(false);
  const inFlightRef = useRef({ conversations: false, agents: false });
  const messagesInFlightRef = useRef<Set<number>>(new Set());
  const messageRequestTokenRef = useRef<Map<number, number>>(new Map());
  const pendingLoadsRef = useRef(0);
  const sendingRef = useRef(false);
  const seenMessageIdRef = useRef<Map<number, number>>(new Map());
  const optimisticIdRef = useRef(-1);
  const params = useLocalSearchParams<{ conversationId?: string }>();

  const invalidateMessageLoad = (conversationId: number) => {
    messageRequestTokenRef.current.set(
      conversationId,
      (messageRequestTokenRef.current.get(conversationId) ?? 0) + 1,
    );
  };

  useFocusEffect(
    useCallback(() => {
      const raw = Array.isArray(params.conversationId) ? params.conversationId[0] : params.conversationId;
      if (!raw) {
        handledParamRef.current = null;
        return;
      }
      if (handledParamRef.current === raw) return;

      const id = Number(raw);
      if (!authOk || loading || !Number.isInteger(id) || id <= 0) return;

      handledParamRef.current = raw;
      consumePendingConversationId();
      setSelectedConversation(id);
      router.setParams({ conversationId: undefined });
    }, [params.conversationId, loading, authOk]),
  );

  const beginBackgroundLoad = () => {
    if (!mountedRef.current || logoutStartedRef.current) return;
    pendingLoadsRef.current += 1;
    setRefreshing(true);
  };

  const endBackgroundLoad = () => {
    if (!mountedRef.current || logoutStartedRef.current) return;
    pendingLoadsRef.current = Math.max(0, pendingLoadsRef.current - 1);
    if (pendingLoadsRef.current === 0) setRefreshing(false);
  };

  const updateConversations = (updater: (current: Conversation[]) => Conversation[]) => {
    if (!canUseLivechat()) return;
    setConversations((current) => {
      const next = updater(current);
      setCached(CACHE_KEYS.conversations, next, CACHE_TTL.conversations);
      return next;
    });
  };

  const canUseLivechat = () =>
    mountedRef.current && authenticatedRef.current && !logoutStartedRef.current;

  const handleAuthFailure = () => {
    if (!mountedRef.current || logoutStartedRef.current) return;
    logoutStartedRef.current = true;
    authenticatedRef.current = false;
    setPushAuthEnabled(false);
    clearAllCached();
    router.replace("/login");
  };

  const checkAuth = async (): Promise<boolean> => {
    if (logoutStartedRef.current || !mountedRef.current) return false;
    try {
      await checkLivechatAuth();
      if (logoutStartedRef.current || !mountedRef.current) return false;
      authenticatedRef.current = true;
      setAuthOk(true);
      setPushAuthEnabled(true);
      void registerForPushIfPermitted();
      return true;
    } catch (error: any) {
      if (logoutStartedRef.current || !mountedRef.current) return false;
      const status = error?.response?.status;
      if (status === 401 || status === 403) {
        handleAuthFailure();
        return false;
      }

      const cachedAuth = readCached(CACHE_KEYS.auth);
      if (cachedAuth) {
        authenticatedRef.current = true;
        setAuthOk(true);
        setPushAuthEnabled(true);
        void registerForPushIfPermitted();
        return true;
      }

      handleAuthFailure();
      return false;
    }
  };

  const loadAgents = async (): Promise<boolean> => {
    if (inFlightRef.current.agents) return true;
    if (!canUseLivechat()) return false;
    inFlightRef.current.agents = true;
    beginBackgroundLoad();

    try {
      const res = await api.get("/api/mobile/livechat/agents");
      if (!canUseLivechat()) return false;
      const next = Array.isArray(res.data) ? res.data : [];
      setAgents(next);
      setCached(CACHE_KEYS.agents, next, CACHE_TTL.agents);
      return true;
    } catch (error: any) {
      if (!canUseLivechat()) return false;
      const status = error?.response?.status;
      if (status === 401 || status === 403) handleAuthFailure();
      return false;
    } finally {
      inFlightRef.current.agents = false;
      endBackgroundLoad();
    }
  };

  const loadConversations = async (): Promise<boolean> => {
    if (inFlightRef.current.conversations) return true;
    if (!canUseLivechat()) return false;
    inFlightRef.current.conversations = true;
    beginBackgroundLoad();

    try {
      const result = await fetchConversations();
      if (!canUseLivechat()) return false;
      if (result.status === "unauthorized") {
        handleAuthFailure();
        return false;
      }
      if (result.status === "error") {
        setConversationsError(true);
        return false;
      }

      setConversationsError(false);

      const convs = result.conversations.map((conv) => {
        const seen = seenMessageIdRef.current.get(conv.id);
        if (
          selectedConversationRef.current === conv.id ||
          (seen != null && (conv.lastMessageId ?? 0) <= seen)
        ) {
          return { ...conv, unreadCount: 0 };
        }
        return conv;
      });

      if (firstConversationLoadRef.current) {
        firstConversationLoadRef.current = false;
        for (const conv of result.conversations) {
          seedConversation(conv.id, conv.lastMessageId ?? 0);
        }
      }

      for (const conv of convs) {
        if (conv.lastMessageId != null) {
          notifyNewMessage({
            conversationId: conv.id,
            messageId: conv.lastMessageId,
            sender: conv.lastMessageSender,
            muted: conv.muted,
          });
        }
      }

      setConversations(convs);
      setCached(CACHE_KEYS.conversations, convs, CACHE_TTL.conversations);
      conversationsVersionRef.current += 1;
      return true;
    } catch {
      if (!canUseLivechat()) return false;
      setConversationsError(true);
      return false;
    } finally {
      inFlightRef.current.conversations = false;
      endBackgroundLoad();
    }
  };

  const loadMessages = async (conversationId: number): Promise<boolean> => {
    if (messagesInFlightRef.current.has(conversationId)) return true;
    if (!canUseLivechat()) return false;
    messagesInFlightRef.current.add(conversationId);
    const requestToken = (messageRequestTokenRef.current.get(conversationId) ?? 0) + 1;
    messageRequestTokenRef.current.set(conversationId, requestToken);
    const conversationsVersion = conversationsVersionRef.current;
    beginBackgroundLoad();

    try {
      const res = await api.get(`/api/mobile/livechat/conversations/${conversationId}`);
      if (!canUseLivechat()) return false;
      const data = res.data as any;

      if (messageRequestTokenRef.current.get(conversationId) !== requestToken) {
        return true;
      }

      const isSelected = selectedConversationRef.current === conversationId;
      const conversationsStale = conversationsVersionRef.current !== conversationsVersion;
      const serverMessages = Array.isArray(data.messages) ? (data.messages as Message[]) : [];
      const cachedMessages =
        readCached<Message[]>(CACHE_KEYS.messages(conversationId))?.value ?? [];

      setCached(
        CACHE_KEYS.messages(conversationId),
        mergeServerMessages(serverMessages, cachedMessages),
        CACHE_TTL.messages,
      );

      if (!canUseLivechat()) return false;
      if (isSelected) {
        setMessages((current) => mergeServerMessages(serverMessages, current));
      }

      if (!conversationsStale && data.status && data.status !== "open") {
        updateConversations((prev) => {
          const exists = prev.find((c) => c.id === conversationId);
          if (!exists) {
            return [
              ...prev,
              {
                id: conversationId,
                visitorName: data.visitorName ?? "Unknown User",
                visitorEmail: data.visitorEmail ?? "",
                status: data.status,
                lastMessageSender: null,
                lastMessageId: null,
                lastMessagePreview: null,
                unreadCount: 0,
                muted: false,
              },
            ];
          }
          return prev.map((c) =>
            c.id === conversationId
              ? { ...c, ...data, unreadCount: isSelected ? 0 : c.unreadCount ?? 0 }
              : c,
          );
        });
      }

      if (isSelected) {
        if (conversationsStale) {
          updateConversations((prev) =>
            prev.map((c) =>
              c.id === conversationId ? { ...c, unreadCount: 0 } : c,
            ),
          );
        } else {
          const conversation = data as Conversation;
          if (firstMessageLoadRef.current) {
            firstMessageLoadRef.current = false;
            lastMessageIdRef.current = conversation.lastMessageId ?? 0;
            seenMessageIdRef.current.set(conversationId, lastMessageIdRef.current);
          } else if (
            data.lastMessageId != null &&
            data.lastMessageId > lastMessageIdRef.current
          ) {
            notifyNewMessage({
              conversationId,
              messageId: data.lastMessageId,
              sender: data.lastMessageSender,
              muted: data.muted,
            });
            lastMessageIdRef.current = data.lastMessageId;
            seenMessageIdRef.current.set(conversationId, data.lastMessageId);
          }

          updateConversations((prev) =>
            prev.map((c) =>
              c.id === conversationId ? { ...c, ...data, unreadCount: 0 } : c,
            ),
          );
        }
      }

      return true;
    } catch (error: any) {
      if (!canUseLivechat()) return false;
      const status = error?.response?.status;
      if (status === 401 || status === 403) handleAuthFailure();
      return false;
    } finally {
      messagesInFlightRef.current.delete(conversationId);
      endBackgroundLoad();
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      const authenticated = await checkAuth();
      if (!cancelled && authenticated) {
        await Promise.allSettled([loadConversations(), loadAgents()]);
      }
      if (!cancelled) setLoading(false);
    };

    void init();

    const loadingGuard = setTimeout(() => {
      if (!cancelled) setLoading(false);
    }, 12000);

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;

      void (async () => {
        const authenticated = await checkAuth();
        if (!mountedRef.current || !authenticated) return;

        const conversationsCache = readCached<Conversation[]>(CACHE_KEYS.conversations);
        const agentsCache = readCached<any[]>(CACHE_KEYS.agents);

        if (
          !conversationsCache ||
          conversationsCache.stale ||
          !agentsCache ||
          agentsCache.stale
        ) {
          await Promise.allSettled([loadConversations(), loadAgents()]);
          if (!mountedRef.current) return;
        }

        const conversationId = selectedConversationRef.current;
        if (conversationId) {
          const messagesCache = readCached<Message[]>(CACHE_KEYS.messages(conversationId));
          if (!messagesCache || messagesCache.stale) {
            await loadMessages(conversationId).catch(() => {});
          }
        }
      })();
    });

    return () => {
      cancelled = true;
      clearTimeout(loadingGuard);
      appStateSub.remove();
    };
  }, []);

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    if (messages.length > lastMessageCountRef.current) {
      scrollToEndRequestedRef.current = true;
      flatListRef.current?.scrollToEnd({ animated: true });
    }
    lastMessageCountRef.current = messages.length;
  }, [messages]);

  useEffect(() => {
    selectedConversationRef.current = selectedConversation;

    if (selectedConversation) {
      const opened = conversationsRef.current.find((c) => c.id === selectedConversation);
      if (opened) {
        seenMessageIdRef.current.set(selectedConversation, opened.lastMessageId ?? 0);
      }

      conversationsVersionRef.current += 1;
      updateConversations((prev) =>
        prev.map((c) => (c.id === selectedConversation ? { ...c, unreadCount: 0 } : c)),
      );

      scrollToEndRequestedRef.current = false;
      lastMessageCountRef.current = 0;

      const cachedMessages = readCached<Message[]>(
        CACHE_KEYS.messages(selectedConversation),
      )?.value;
      setMessages(cachedMessages ?? []);
      lastMessageIdRef.current = 0;
      firstMessageLoadRef.current = true;
      void loadMessages(selectedConversation);
    } else {
      scrollToEndRequestedRef.current = false;
      lastMessageCountRef.current = 0;
      lastMessageIdRef.current = 0;
      firstMessageLoadRef.current = true;
    }
  }, [selectedConversation]);

  const handleSendMessage = async () => {
    const body = newMessage.trim();
    const conversationId = selectedConversation;
    if (!body || !conversationId || sending || sendingRef.current) return;
    if (!canUseLivechat()) return;
    if (agents.length === 0) {
      Alert.alert("Error", "No agents available");
      return;
    }

    const temporaryId = optimisticIdRef.current--;
    const optimistic: Message = {
      id: temporaryId,
      sender: "agent",
      body,
      createdAt: new Date().toISOString(),
      pending: true,
    };
    const messageKey = CACHE_KEYS.messages(conversationId);

    setNewMessage("");
    sendingRef.current = true;
    setSending(true);
    invalidateMessageLoad(conversationId);
    if (selectedConversationRef.current === conversationId) {
      setMessages((current) => appendOptimisticReply(current, optimistic));
    }
    mutateCached<Message[]>(
      messageKey,
      (current) => appendOptimisticReply(current ?? [], optimistic),
      CACHE_TTL.messages,
    );

    try {
      const response = await api.post(
        `/api/mobile/livechat/conversations/${conversationId}/reply`,
        {
          body,
          agentId: agents[0].id,
          clientNonce: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        },
      );
      const raw = (response.data as any)?.message ?? response.data;
      const id = typeof raw?.id === "number" && Number.isFinite(raw.id) ? raw.id : null;
      const savedBody = typeof raw?.body === "string" ? raw.body : null;
      const createdAt =
        typeof raw?.createdAt === "string" && raw.createdAt.length > 0
          ? raw.createdAt
          : optimistic.createdAt;
      const sender = typeof raw?.sender === "string" && raw.sender.length > 0 ? raw.sender : "agent";
      if (id === null || savedBody === null) {
        throw new Error("Malformed reply response");
      }
      const saved: Message = { id, body: savedBody, createdAt, sender, pending: false };

      if (!canUseLivechat()) return;
      invalidateMessageLoad(conversationId);
      mutateCached<Message[]>(
        messageKey,
        (current) => reconcileOptimisticReply(current ?? [], temporaryId, saved),
        CACHE_TTL.messages,
      );

      if (selectedConversationRef.current === conversationId) {
        setMessages((current) => reconcileOptimisticReply(current, temporaryId, saved));
      }
      conversationsVersionRef.current += 1;
      updateConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                lastMessageId: saved.id,
                lastMessagePreview: saved.body,
                lastMessageSender: "agent",
                unreadCount: 0,
              }
            : c,
        ),
      );
      void loadConversations();
    } catch (error: any) {
      if (!canUseLivechat()) return;
      invalidateMessageLoad(conversationId);
      mutateCached<Message[]>(
        messageKey,
        (current) => rollbackOptimisticReply(current ?? [], temporaryId),
        CACHE_TTL.messages,
      );

      if (selectedConversationRef.current === conversationId) {
        setMessages((current) => rollbackOptimisticReply(current, temporaryId));
        setNewMessage((current) => (current.length === 0 ? body : current));
      }
      Alert.alert("Error", error.response?.data?.error || "Failed to send message");
    } finally {
      sendingRef.current = false;
      if (mountedRef.current && !logoutStartedRef.current) {
        setSending(false);
      }
    }
  };

  const handleLogout = () => {
    if (logoutStartedRef.current) return;
    logoutStartedRef.current = true;
    authenticatedRef.current = false;
    setPushAuthEnabled(false);
    clearAllCached();
    clearPendingConversationId();
    setAuthOk(false);
    setConversations([]);
    setMessages([]);
    setAgents([]);
    setSelectedConversation(null);
    setMenuVisible(false);
    void unregisterForPushNotifications().catch(() => {});

    const logoutRequest = api
      .post("/api/mobile/livechat/auth/logout", undefined, { timeout: 3_000 })
      .catch(() => {});

    if (Platform.OS === "android") {
      void logoutRequest.finally(() => {
        BackHandler.exitApp();
      });
    } else {
      void logoutRequest;
      router.replace("/login");
    }
  };

  const handleSelectConversation = async (id: number) => {
    setSelectedConversation(id);
    try {
      await clearLivechatConversationBubble(id);
    } catch {}
  };

  const closeConversation = async () => {
    if (!selectedConversation || !canUseLivechat()) return;
    const conversationId = selectedConversation;
    Alert.alert("Close Conversation", "Are you sure you want to close this conversation?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Close",
        style: "destructive",
        onPress: async () => {
          if (!canUseLivechat()) return;
          try {
            await api.patch(`/api/mobile/livechat/conversations/${conversationId}`, {
              status: "closed",
            });
            if (!canUseLivechat()) return;
            await clearLivechatConversationBubble(conversationId);
            if (!canUseLivechat()) return;
            setSelectedConversation(null);
            void loadConversations();
            Alert.alert("Success", "Conversation closed");
          } catch (error: any) {
            if (!canUseLivechat()) return;
            Alert.alert("Error", error.response?.data?.error || "Failed to close conversation");
          }
        },
      },
    ]);
  };

  const reopenConversation = async (conversationId: number) => {
    if (!canUseLivechat()) return;
    try {
      await api.patch(`/api/mobile/livechat/conversations/${conversationId}`, {
        status: "open",
      });
      if (!canUseLivechat()) return;
      await loadConversations();
      if (!canUseLivechat()) return;
      await handleSelectConversation(conversationId);
      if (!canUseLivechat()) return;
      Alert.alert("Success", "Conversation reopened");
    } catch (error: any) {
      if (!canUseLivechat()) return;
      Alert.alert("Error", error.response?.data?.error || "Failed to reopen conversation");
    }
  };

  const handleConversationPress = (item: Conversation) => {
    if (item.status === "closed") {
      Alert.alert("Closed Conversation", "Do you want to reopen this conversation?", [
        { text: "Cancel", style: "cancel" },
        { text: "Reopen", onPress: () => reopenConversation(item.id) },
      ]);
    } else {
      void handleSelectConversation(item.id);
    }
  };

  useEffect(() => {
    handleConversationPressRef.current = handleConversationPress;
  });

  const handleConversationPressStable = useCallback(
    (item: Conversation) => handleConversationPressRef.current(item),
    [],
  );

  const toggleMute = async () => {
    const conversationId = selectedConversation;
    if (!conversationId || !canUseLivechat()) return;
    const current = conversationsRef.current.find((c) => c.id === conversationId);
    const nextMuted = !current?.muted;
    try {
      await api.patch(`/api/mobile/livechat/conversations/${conversationId}`, {
        muted: nextMuted,
      });
      if (!canUseLivechat()) return;
      if (nextMuted) {
        await clearLivechatConversationBubble(conversationId);
      }
      conversationsVersionRef.current += 1;
      updateConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, muted: nextMuted } : c)),
      );
    } catch (error: any) {
      if (!canUseLivechat()) return;
      Alert.alert("Error", error.response?.data?.error || "Failed to update mute");
    }
  };

  usePolling(
    async () => {
      if (!authOk) return true;
      const [conversationsOk, agentsOk] = await Promise.all([
        loadConversations(),
        loadAgents(),
      ]);
      return conversationsOk && agentsOk;
    },
    { intervalMs: 15000, maxIntervalMs: 60000, enabled: authOk && !loading },
  );

  usePolling(
    async () => {
      const conversationId = selectedConversationRef.current;
      if (!conversationId || sendingRef.current) return true;
      return loadMessages(conversationId);
    },
    {
      intervalMs: 5000,
      maxIntervalMs: 60000,
      enabled: authOk && selectedConversation !== null,
    },
  );

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#2563eb" />
      </View>
    );
  }

  if (!selectedConversation) {
    return (
      <SafeAreaView style={styles.container} edges={["top"]}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => setMenuVisible(true)} style={styles.headerButton}>
            <Text style={styles.menuIcon}>☰</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>LiveChat Conversations</Text>
          <TouchableOpacity onPress={handleLogout} style={styles.headerButton}>
            <Text style={styles.logoutText}>Logout</Text>
          </TouchableOpacity>
        </View>
        {refreshing ? (
          <ActivityIndicator size="small" color="#2563eb" style={styles.refreshIndicator} />
        ) : null}
        {conversationsError && conversations.length > 0 ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorBannerText}>Could not refresh conversations.</Text>
            <TouchableOpacity
              onPress={() => {
                setConversationsError(false);
                loadConversations();
              }}
            >
              <Text style={styles.retryText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {conversations.length === 0 ? (
          <View style={styles.center}>
            <Text style={styles.emptyText}>No conversations yet</Text>
          </View>
        ) : (
          <FlatList
            data={conversations}
            keyExtractor={(item) => item.id.toString()}
            renderItem={({ item }) => (
              <ConversationRow item={item} onPress={handleConversationPressStable} />
            )}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={7}
            updateCellsBatchingPeriod={50}
            removeClippedSubviews={Platform.OS === "android"}
            refreshing={refreshing}
            onRefresh={() => {
              void Promise.all([loadConversations(), loadAgents()]);
            }}
          />
        )}

        <Modal visible={menuVisible} transparent animationType="fade" onRequestClose={() => setMenuVisible(false)}>
          <TouchableOpacity style={styles.menuOverlay} activeOpacity={1} onPress={() => setMenuVisible(false)}>
            <View style={styles.menuContent}>
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  setMenuVisible(false);
                  router.push("/account-settings");
                }}
              >
                <Text style={styles.menuText}>Account Settings</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  setMenuVisible(false);
                  router.push("/agents");
                }}
              >
                <Text style={styles.menuText}>Agents</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  setMenuVisible(false);
                  router.push("/settings");
                }}
              >
                <Text style={styles.menuText}>Settings</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </Modal>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => setSelectedConversation(null)} style={styles.headerButton}>
          <Text style={styles.backText}>←</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {conversations.find((c) => c.id === selectedConversation)?.visitorName || "Chat"}
        </Text>
        <View style={styles.headerRight}>
          <TouchableOpacity onPress={toggleMute} style={styles.headerButton}>
            <Text style={styles.logoutText}>
              {conversations.find((c) => c.id === selectedConversation)?.muted ? "Unmute" : "Mute"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={closeConversation} style={styles.headerButton}>
            <Text style={styles.logoutText}>Close</Text>
          </TouchableOpacity>
        </View>
      </View>

      {refreshing ? (
        <ActivityIndicator size="small" color="#2563eb" style={styles.refreshIndicator} />
      ) : null}

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? insets.top + 52 : 0}
        style={styles.flex}
      >
        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={(item) => item.id.toString()}
          contentContainerStyle={styles.messagesList}
          onContentSizeChange={() => {
            if (scrollToEndRequestedRef.current) {
              scrollToEndRequestedRef.current = false;
              flatListRef.current?.scrollToEnd({ animated: true });
            }
          }}
          renderItem={({ item }) => <MessageBubble item={item} />}
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          windowSize={9}
          updateCellsBatchingPeriod={50}
          removeClippedSubviews={Platform.OS === "android"}
        />
        <View style={[styles.inputContainer, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <TextInput
            style={styles.input}
            value={newMessage}
            onChangeText={setNewMessage}
            placeholder="Type a message..."
            multiline
          />
          <TouchableOpacity
            style={[styles.sendButton, (!newMessage.trim() || sending) && styles.sendButtonDisabled]}
            onPress={handleSendMessage}
            disabled={!newMessage.trim() || sending}
          >
            <Text style={styles.sendButtonText}>{sending ? "..." : "Send"}</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff" },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#e5e7eb",
    backgroundColor: "#040f2d",
  },
  headerButton: { minWidth: 44, alignItems: "center", justifyContent: "center" },
  refreshIndicator: { paddingVertical: 6 },
  headerRight: { flexDirection: "row", alignItems: "center", minWidth: 44 },
  headerTitle: { color: "#fff", fontSize: 18, fontWeight: "600", flex: 1, textAlign: "center" },
  backText: { color: "#fff", fontSize: 24 },
  menuIcon: { color: "#fff", fontSize: 24 },
  logoutText: { color: "#fff", fontSize: 14 },
  errorBanner: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#fef2f2",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#fecaca",
  },
  errorBannerText: { color: "#991b1b", flex: 1 },
  retryText: { color: "#2563eb", fontWeight: "600", marginLeft: 8 },
  conversationItem: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#f0f0f0",
  },
  conversationName: { fontSize: 16, fontWeight: "600", color: "#111" },
  conversationEmail: { fontSize: 13, color: "#666", marginTop: 2 },
  mutedText: { fontSize: 12, color: "#888", marginTop: 2 },
  closedText: { fontSize: 12, color: "#d33", marginTop: 2 },
  conversationMeta: { alignItems: "flex-end", marginLeft: 8 },
  unreadBadge: {
    backgroundColor: "#27a343",
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 6,
    marginBottom: 4,
  },
  unreadBadgeText: { color: "#fff", fontSize: 12, fontWeight: "600" },
  emptyText: { color: "#666", fontSize: 16 },
  messagesList: { padding: 12 },
  messageBubble: { maxWidth: "80%", padding: 10, borderRadius: 12, marginBottom: 8 },
  pendingMessage: { opacity: 0.7 },
  agentMessage: { alignSelf: "flex-end", backgroundColor: "#2563eb" },
  visitorMessage: { alignSelf: "flex-start", backgroundColor: "#e5e7eb" },
  messageText: { fontSize: 15 },
  agentMessageText: { color: "#fff" },
  visitorMessageText: { color: "#111" },
  messageTime: { fontSize: 11, marginTop: 4 },
  agentMessageTime: { color: "rgba(255,255,255,0.8)", textAlign: "right" },
  visitorMessageTime: { color: "#666" },
  flex: { flex: 1 },
  inputContainer: {
    flexDirection: "row",
    alignItems: "flex-end",
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: "#e5e7eb",
    backgroundColor: "#fff",
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    maxHeight: 100,
    fontSize: 15,
    backgroundColor: "#fff",
  },
  sendButton: {
    marginLeft: 8,
    backgroundColor: "#2563eb",
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  sendButtonDisabled: { opacity: 0.5 },
  sendButtonText: { color: "#fff", fontWeight: "600" },
  menuOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.3)", justifyContent: "flex-start" },
  menuContent: { backgroundColor: "#fff", marginTop: 60, marginHorizontal: 12, borderRadius: 8, overflow: "hidden" },
  menuItem: { padding: 14, borderBottomWidth: 1, borderBottomColor: "#f0f0f0" },
  menuText: { fontSize: 16, color: "#111" },
});