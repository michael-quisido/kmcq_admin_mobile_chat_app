import { api } from "../api";
import { fetchCached, invalidateCached } from "../data/cache";
import { CACHE_KEYS, CACHE_TTL } from "../data/cacheKeys";

export interface LivechatUser {
  id: number;
  username: string;
  email?: string | null;
}

export interface AuthMeResponse {
  user: LivechatUser;
}

export async function fetchLivechatAuth(): Promise<AuthMeResponse> {
  const response = await api.get("/api/mobile/livechat/auth/me");
  return response.data as AuthMeResponse;
}

export function checkLivechatAuth(force = false): Promise<AuthMeResponse> {
  return fetchCached(CACHE_KEYS.auth, fetchLivechatAuth, {
    ttlMs: CACHE_TTL.auth,
    force,
  });
}

export function clearLivechatAuth(): void {
  invalidateCached(CACHE_KEYS.auth);
}
