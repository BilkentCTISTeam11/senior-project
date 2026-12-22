/**
 * S1-UX (R35-G5): the unsent composer text survives closing and reopening the AI panel (Escape, FAB, route change inside the editor).
 * In memory only, per user and design: never written to storage, never sent anywhere, gone with the page.
 */
const drafts = new Map<string, string>();

const keyOf = (userId: string | null, designId?: string) => `${userId ?? 'anonymous'}:${designId ?? ''}`;

export function readDraft(userId: string | null, designId?: string): string {
  return drafts.get(keyOf(userId, designId)) ?? '';
}

export function writeDraft(userId: string | null, designId: string | undefined, text: string): void {
  const key = keyOf(userId, designId);
  if (text === '') drafts.delete(key);
  else drafts.set(key, text);
}

export function clearDraftsForTests(): void {
  drafts.clear();
}
