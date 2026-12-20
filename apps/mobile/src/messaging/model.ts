import { ApiError, type MessageView, type ThreadSummary } from '@keyif/api-client';

export type LocalMessage = MessageView & { delivery?: 'sending' | 'failed'; failureCode?: string; permanent?: boolean; designId?: string; localDesign?: { id: string; name: string } };
export const badgeLabel = (count: number) => count > 0 ? (count > 9 ? '9+' : String(count)) : undefined;
export const pollingEnabled = (signedIn: boolean, focused: boolean, active: boolean) => signedIn && focused && active;
export const excerpt = (thread: ThreadSummary, you: string) => thread.lastMessage
  ? `${thread.lastMessage.mine ? `${you}: ` : ''}${thread.lastMessage.body}` : '';
/** Threads with unread messages come first, together; each group keeps the API order (newest message first). */
export const unreadFirst = (threads: ThreadSummary[]) =>
  [...threads.filter((thread) => thread.unreadCount > 0), ...threads.filter((thread) => thread.unreadCount <= 0)];

export const existingThread = (threads: ThreadSummary[] | undefined, productId: string, vendorId: string) =>
  threads?.find((thread) => thread.status === 'OPEN' && thread.product?.id === productId && thread.vendor.id === vendorId);

export const transientReplyError = (error: unknown) => error instanceof ApiError
  ? error.statusCode === 0 || error.statusCode >= 500 || error.statusCode === 408 || error.statusCode === 429
  : error instanceof TypeError || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));

export const isClientError = (error: unknown) => error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500;
export const conversationNotFound = (error: unknown) => error instanceof ApiError &&
  (error.code === 'NOT_FOUND' || error.statusCode === 400 || error.statusCode === 404);

export function reconcileOutbox(outbox: LocalMessage[], messages: MessageView[]) {
  return outbox.filter((local) => !messages.some((message) => message.mine && message.body === local.body && (!local.designId || message.attachedDesign?.id === local.designId) &&
    Date.parse(message.sentAt) >= Date.parse(local.sentAt) - 5000));
}

export function groupByDay(messages: LocalMessage[]) {
  const groups: { day: string; date: Date; messages: LocalMessage[] }[] = [];
  for (const message of messages) {
    const date = new Date(message.sentAt);
    const day = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const last = groups[groups.length - 1];
    if (last?.day === day) last.messages.push(message);
    else groups.push({ day, date, messages: [message] });
  }
  return groups;
}

/** Keeps the incoming messages that belonged below the unread divider. */
export function unreadDividerIds(previous: string[], messages: LocalMessage[], initialized: boolean) {
  const unreadIncoming = messages.filter((message) => !message.mine && !message.readAt).map((message) => message.id);
  if (!initialized) return unreadIncoming;
  const added = unreadIncoming.filter((id) => !previous.includes(id));
  return added.length ? [...previous, ...added] : previous; // same reference when nothing changed, or the effect re-renders forever
}

/** The divider belongs immediately before the first message in its saved unread group. */
export function firstUnreadDividerIndex(messages: LocalMessage[], unreadIds: string[]) {
  return messages.findIndex((message) => unreadIds.includes(message.id));
}

export function relativeTime(iso: string, t: (key: string, values?: { count: number }) => string, now = Date.now()) {
  // Hermes does not provide Intl.RelativeTimeFormat. Keep these labels in our translations.
  const seconds = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return t('messages.justNow');
  if (seconds < 3600) return t('messages.minutesAgo', { count: Math.floor(seconds / 60) });
  if (seconds < 86400) return t('messages.hoursAgo', { count: Math.floor(seconds / 3600) });
  return t('messages.daysAgo', { count: Math.floor(seconds / 86400) });
}

export function designSummary(summary: unknown) {
  if (!summary || typeof summary !== 'object') return null;
  const snapshot = summary as Record<string, unknown>;
  if (typeof snapshot.total !== 'number' || typeof snapshot.currency !== 'string' || !/^[A-Z]{3}$/.test(snapshot.currency) || !Array.isArray(snapshot.vendors)) return null;
  return { total: snapshot.total, currency: snapshot.currency, vendorCount: snapshot.vendors.length };
}

export const permanentReplyFailure = (message: LocalMessage) => !!message.permanent ||
  ['THREAD_CLOSED', 'THREAD_RESTRICTED', 'THREAD_BLOCKED', 'VENDOR_UNAVAILABLE', 'VENDOR_READ_ONLY', 'VENDOR_NOT_APPROVED', 'PRODUCT_DISPLAY_ONLY', 'VENDOR_DISPLAY_ONLY'].includes(message.failureCode ?? '');

export function recoveredReplyFailure(message: LocalMessage, thread: ThreadSummary | undefined, vendorApproved: boolean) {
  if (!thread || thread.status === 'CLOSED' || thread.restricted) return false;
  switch (message.failureCode) {
    case 'THREAD_CLOSED': return true;
    case 'THREAD_RESTRICTED': return !thread.restricted;
    case 'THREAD_BLOCKED': return !thread.blockedByUser;
    case 'VENDOR_UNAVAILABLE': return thread.vendorAvailable === true;
    case 'VENDOR_READ_ONLY':
    case 'VENDOR_NOT_APPROVED': return vendorApproved;
    default: return false;
  }
}
