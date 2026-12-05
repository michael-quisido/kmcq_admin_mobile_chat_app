export interface LivechatMessage {
  id: number;
  sender: string;
  body: string;
  createdAt: string;
  pending?: boolean;
}

export function appendOptimisticReply(
  messages: LivechatMessage[],
  message: LivechatMessage,
): LivechatMessage[] {
  return [...messages, message];
}

export function reconcileOptimisticReply(
  messages: LivechatMessage[],
  temporaryId: number,
  saved: LivechatMessage,
): LivechatMessage[] {
  return messages.map((message) =>
    message.id === temporaryId ? { ...saved, pending: false } : message,
  );
}

export function rollbackOptimisticReply(
  messages: LivechatMessage[],
  temporaryId: number,
): LivechatMessage[] {
  return messages.filter((message) => message.id !== temporaryId);
}

export function mergeServerMessages(
  serverMessages: LivechatMessage[],
  current: LivechatMessage[],
): LivechatMessage[] {
  return [...serverMessages, ...current.filter((message) => message.pending)];
}
