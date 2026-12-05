# LiveChat Performance and Caching Design

Date: 2026-12-05

## Problem

The Android app feels slow because screens block on fresh network requests, LiveChat polls aggressively, sending replies waits for multiple round-trips, and startup/resume triggers duplicate auth and push-registration work. The backend response times are usually fast, so the perceived slowness comes from app-side request orchestration and rendering.

## Goals

- Render cached content immediately when available.
- Keep fresh data without full-screen loading blockers.
- Reduce unnecessary network traffic with foreground-only polling, slower intervals, and backoff.
- Deduplicate concurrent requests and repeated auth/push work.
- Make replies appear immediately with optimistic UI.
- Reduce chat-list rendering overhead.
- Preserve existing behavior and screen layouts.

## Non-Goals

- No backend, API contract, database, or server changes.
- No persistent chat storage across app restarts.
- No WebSocket or server-sent events in this phase.
- No new third-party caching dependency.
- No redesign of screens beyond loading/refresh states.

## Selected Approach

Use one shared in-memory cache with cache-first hooks and single-flight request deduplication. Keep polling, but make it smarter and lifecycle-aware.

## Architecture

### Cache Module

Add a small shared cache module, for example `src/lib/data/cache.ts`, providing:

- `get<T>(key): T | undefined`
- `set<T>(key, value, ttlMs): void`
- `invalidate(key): void`
- `invalidatePrefix(prefix): void`
- `clear(): void`
- `subscribe(key, listener): () => void`
- `fetchWithCache<T>(key, fetcher, options): Promise<T>`
- `getInFlight(key): Promise<T> | undefined` via internal request deduplication

Cache entries store `{ value, updatedAt, ttlMs }`.

The cache is memory-only and is cleared on logout and on a confirmed `401/403`.

### Cached Resource Hook

Add a reusable hook, for example `src/lib/data/useCachedResource.ts`:

```ts
type CachedResourceState<T> = {
  data: T | undefined;
  isLoading: boolean;
  isRefreshing: boolean;
  error: boolean;
  updatedAt: number | null;
  refresh: () => Promise<void>;
};
```

Behavior:

- `isLoading` is true only when there is no cached data and a request is running.
- With cached data, the hook returns the cached value immediately and sets `isRefreshing` during background refresh.
- Concurrent callers share one in-flight request for the same key.
- Failed refreshes keep the last cached value and set `error`.
- A successful refresh updates subscribers.

### Request Deduplication

All cache reads that trigger network access go through a keyed in-flight map. If a request for a key is already running, callers await the same promise instead of issuing another request.

Request keys:

- `livechat:conversations`
- `livechat:agents`
- `livechat:messages:<conversationId>`
- `livechat:settings`
- `livechat:account`
- `livechat:auth`

### TTL and Invalidation

Suggested defaults:

- Messages: 5 seconds
- Conversations: 30 seconds
- Agents: 60 seconds
- Settings: 60 seconds
- Account: 60 seconds
- Auth session: 30 seconds

Invalidation rules:

- Logout: clear all cache.
- `401/403`: clear cache and route to login once.
- Sending a reply: immediately update the cached message list and conversation preview; then reconcile with the server.
- Closing, reopening, or muting a conversation: update or invalidate the relevant conversation entry.
- Account or settings mutations: invalidate the affected key after success.

## Screen Behavior

### LiveChat Conversation List

- First load with no cache: show the existing full-screen loading indicator.
- Later loads with cache: render the list immediately and show a small inline refreshing indicator.
- Remove polling-related full-screen loading.
- On refresh failure with cached data: keep the list and show the existing error banner; do not replace content with a spinner.
- Preserve unread, muted, closed, and seed/notification behavior.

### Open Conversation

- When a conversation opens, render cached messages instantly if present.
- Fetch latest messages in the background and show an inline refreshing indicator.
- Keep the previous message list visible during refresh.
- Keep the send composer usable while refreshing.

### Settings, Account Settings, and Agents

- Use the same cache-first loading behavior.
- Show a full-screen spinner only when no cached data exists.
- Show cached content immediately on later visits, with an inline refresh indicator.
- Keep mutation flows unchanged, invalidating affected cache entries on success.

### Notification Sound

- Continue loading local preferences and permission state.
- Use a full-screen spinner only for the initial local load.
- Do not introduce network caching for local-only state.

## Polling and Backoff

Polling is foreground-only.

- Conversation list and agents: every 15 seconds.
- Open conversation messages: every 5 seconds.
- Stop intervals when the app is backgrounded.
- On resume, refresh immediately only if the cached value is stale; otherwise continue normal polling.
- Do not reset all refs on resume.
- Backoff on repeated failures: 5s, 10s, 20s, 40s, 60s maximum.
- Reset backoff after a successful request.
- Suspend retries after `401/403` until the next successful authentication.

## Optimistic Replies

When the user sends a reply:

1. Trim and validate the message as today.
2. Create a temporary message with a client-only id and a pending status.
3. Append it to the cached and visible message list immediately.
4. Clear the composer immediately.
5. Send the existing reply request.
6. On success, replace the temporary message with the returned/server message and refresh/invalidate the conversation entry.
7. On failure, remove the temporary message, restore the original text to the composer when the composer is still empty, and show the existing error alert.

The server request shape remains unchanged, including `clientNonce`.

## Auth and Push Deduplication

### Auth

- Add a single-flight session check so index, login routing, LiveChat, and resume can share one auth request.
- Cache the successful auth result briefly.
- On `401/403`, clear the cache and route to login once.

### Push Registration

- Make push registration single-flight.
- Remember the last successfully registered device token and skip duplicate registrations for the same token.
- Remove the resume behavior that resets `pushRegistrationAttemptedRef` and re-triggers registration on every app resume.
- Attempt registration after successful authentication, on token rollover, and when the user explicitly enables push.
- On `401`, stop retry attempts until the next successful auth instead of flooding the endpoint.

## Rendering

- Memoize conversation and message row components.
- Use stable keys.
- Tune `FlatList` with appropriate `initialNumToRender`, `maxToRenderPerBatch`, `windowSize`, `updateCellsBatchingPeriod`, and Android `removeClippedSubviews` where safe.
- Auto-scroll to the end only when a new message is appended, not on every content-size change.
- Avoid replacing arrays with equivalent data when nothing changed.

## Error Handling

- Keep stale cached data visible when refreshes fail.
- Show the existing inline error/retry UI where available.
- Clear cache and redirect once on authentication failure.
- Never show a full-screen spinner when cached content exists.

## Testing

Add or update unit tests for:

- Cache TTL expiry and invalidation.
- Single-flight deduplication for concurrent requests.
- Cache-first hook behavior: cached render, background refresh, error preservation.
- Polling backoff and foreground-only behavior.
- Optimistic message append, success reconciliation, and failure rollback.
- Push registration deduplication and `401` suspension.
- Auth single-flight behavior.

Run the existing Jest suite, TypeScript, and lint checks for touched files.

## Rollout

- Implement behind the existing screen behavior; no feature flag required.
- Rebuild a preview APK and test on Android:
  - Cold start with no cache.
  - Reopen LiveChat with cache.
  - Open a conversation, send a reply, and observe immediate optimistic display.
  - Background/resume and verify polling pauses/resumes without duplicate bursts.
  - Sign out and verify cache clearing.
  - Verify push registration logs are no longer duplicated.
