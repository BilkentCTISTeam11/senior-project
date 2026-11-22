/** Tab-local navigation pointers only: never messages, drafts, photos or auth credentials. */
export interface ChatResume {
  conversationId: string | null;
  panel?: { open: boolean; view: 'home' | 'chat' };
}
const PREFIX = 'renoda.ai.chat.v1:';
const keyOf = (userId: string, designId?: string) => `${PREFIX}${JSON.stringify([userId, designId ?? null])}`;
/** Every chat-resume entry of every user and design: called when the auth store is cleared (logout, revoked session). */
export function clearChatResume(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) sessionStorage.removeItem(key);
  } catch {
    /* Storage may be blocked; there is nothing to clear then. */
  }
}
export function readChatResume(userId: string, designId?: string): ChatResume {
  try {
    const value = JSON.parse(sessionStorage.getItem(keyOf(userId, designId)) ?? 'null');
    if (!value || typeof value !== 'object') return { conversationId: null };
    return {
      conversationId:
        typeof value.conversationId === 'string' &&
        value.conversationId.length > 0 &&
        value.conversationId.length <= 128
          ? value.conversationId
          : null,
      ...(typeof value.panel?.open === 'boolean' && ['home', 'chat'].includes(value.panel.view)
        ? { panel: { open: value.panel.open, view: value.panel.view } }
        : {}),
    };
  } catch {
    return { conversationId: null };
  }
}
export function writeChatResume(
  userId: string,
  designId: string | undefined,
  patch: Partial<ChatResume>,
): void {
  try {
    sessionStorage.setItem(
      keyOf(userId, designId),
      JSON.stringify({ ...readChatResume(userId, designId), ...patch }),
    );
  } catch {
    /* Storage may be blocked or full; in-memory chat still works. */
  }
}
