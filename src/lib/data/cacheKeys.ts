export const CACHE_KEYS = {
  auth: "livechat:auth",
  conversations: "livechat:conversations",
  agents: "livechat:agents",
  messages: (conversationId: number) => `livechat:messages:${conversationId}`,
  settings: "livechat:settings",
  account: "livechat:account",
} as const;

export const CACHE_TTL = {
  auth: 30_000,
  conversations: 30_000,
  agents: 60_000,
  messages: 5_000,
  settings: 60_000,
  account: 60_000,
} as const;
