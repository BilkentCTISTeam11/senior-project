/** Tab-local navigation pointers only: never messages, drafts, photos or auth credentials. */
export interface ChatResume {
  conversationId: string | null;
  panel?: { open: boolean; view: 'home' | 'chat' };
}
const keyOf = (userId: string, designId?: string) =>
  `renoda.ai.chat.v1:${JSON.stringify([userId, designId ?? null])}`;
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
