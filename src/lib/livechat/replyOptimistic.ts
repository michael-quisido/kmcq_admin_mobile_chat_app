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
  const savedMessage = { ...saved, pending: false };
  const temporaryIndex = messages.findIndex((message) => message.id === temporaryId);
  const savedIndex = messages.findIndex((message) => message.id === saved.id);

  if (temporaryIndex === -1) {
    if (savedIndex !== -1) {
      return messages;
    }
    return [...messages, savedMessage];
  }

  if (savedIndex !== -1 && savedIndex !== temporaryIndex) {
    return messages.filter((message) => message.id !== temporaryId);
  }

  return messages.map((message) =>
    message.id === temporaryId ? savedMessage : message,
  );
}

export function rollbackOptimisticReply(
  messages: LivechatMessage[],
  temporaryId: number,
): LivechatMessage[] {
  if (!messages.some((message) => message.id === temporaryId)) {
    return messages;
  }
  return messages.filter((message) => message.id !== temporaryId);
}

export function mergeServerMessages(
  serverMessages: LivechatMessage[],
  current: LivechatMessage[],
): LivechatMessage[] {
  return [...serverMessages, ...current.filter((message) => message.pending)];
}
