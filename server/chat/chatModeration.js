// Only account-authored messages are hidden. Keep the rest of each discussion,
// including replies, but remove their quoted previews.
export function publicChatMessage(message, hiddenThrough) {
  const hidden = entry => {
    const until = hiddenThrough.get(Number(entry.userId));
    return until !== undefined && Number(entry.t || 0) <= until;
  };
  if (hidden(message)) return null;
  if (message.replyTo && hidden(message.replyTo)) {
    const { replyTo, ...withoutQuote } = message;
    return withoutQuote;
  }
  return message;
}

export function createChatModeration({ archive, rooms, emit }) {
  return async function hideChatMessages(userId) {
    if (!Number.isSafeInteger(userId) || userId < 1) return;
    // Install the cutoff before yielding so queued sends cannot republish text.
    const saved = archive.hideAuthor(userId);
    for (const room of rooms.values()) {
      room.chatHiddenAt = archive.lastHiddenAt;
      const removed = new Set();
      const messages = [];
      for (const message of room.chatMessages) {
        const visible = archive.publicMessage(message);
        if (!visible) removed.add(message.id);
        else {
          if (visible !== message) removed.add(message.replyTo.id);
          messages.push(visible);
        }
      }
      if (!removed.size) continue;
      room.chatMessages = messages;
      emit(room.id, { messageIds: [...removed] });
    }
    try {
      await saved;
      return true;
    } catch (error) {
      console.error("[chat-audit] unable to persist moderation", error.code || error.message);
      return false;
    }
  };
}
