import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { useAuthStore } from '../auth/auth.store';
import { showToast, useToastStore } from '../components/ui/Toast';
import { personNow, type ThreadDetail, useReply } from './messaging.api';
import { isUnclear, readNow, sendErrorText, type Voice } from './sendError';

interface Unsent {
  body: string;
  design: { id: string; name: string } | null;
  error: string | null;
  sending: boolean;
}
const EMPTY: Unsent = { body: '', design: null, error: null, sending: false };

/**
 * GENEL-24: the text a person has not sent yet, per conversation. It outlives the page, so a send that fails after they left does
 * not lose it. Memory only, and gone when another person, or nobody, is signed in.
 */
export const useUnsent = create<{ texts: Record<string, Unsent> }>(() => ({ texts: {} }));
/** The conversation on screen, and the toasts that say something about another one. */
let onScreen: string | null = null;
const told = new Map<string, number>();
const untell = (threadId: string) => {
  const toast = told.get(threadId);
  if (toast !== undefined) useToastStore.getState().dismiss(toast);
  told.delete(threadId);
};
useAuthStore.subscribe((now, before) => {
  if (now.principal?.id === before.principal?.id) return;
  useUnsent.setState({ texts: {} });
  [...told.keys()].forEach(untell);
});
const unsentOf = (threadId: string) => useUnsent.getState().texts[threadId] ?? EMPTY;
const change = (threadId: string, part: Partial<Unsent>) =>
  useUnsent.setState(({ texts }) => ({ texts: { ...texts, [threadId]: { ...unsentOf(threadId), ...part } } }));

/**
 * The composer of one conversation, for buyer and vendor. `to` is the other side's name; `closed` is true while nobody can write.
 * Mount it once per conversation (`key`).
 */
export function useComposer(threadId: string, voice: Voice, to: string, closed: boolean) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reply = useReply(threadId);
  const { body, design, error, sending } = useUnsent((state) => state.texts[threadId]) ?? EMPTY;

  useEffect(() => {
    onScreen = threadId;
    untell(threadId);
    return () => {
      if (onScreen === threadId) onScreen = null;
    };
  }, [threadId]);
  // Open again: the refusal is over.
  const wasClosed = useRef(closed);
  useEffect(() => {
    if (wasClosed.current && !closed) change(threadId, { error: null });
    wasClosed.current = closed;
  }, [closed, threadId]);

  /** The conversation after a failed send. With a new message of ours like this one in it, only the answer was lost. */
  const arrivedAfterAll = async (failure: unknown, known: Set<string>, text: string, me: string | null) => {
    if (personNow() !== me) return false;
    const now = await readNow<ThreadDetail>(`/inquiries/${threadId}`).catch(() => null);
    if (!now || personNow() !== me) return false;
    client.setQueryData(['inquiry', threadId], now);
    return (
      isUnclear(failure) &&
      now.messages.some((m) => m.mine && !known.has(m.id) && m.body === text && (m.attachedDesign?.id ?? null) === (design?.id ?? null))
    );
  };

  const send = async () => {
    // The store, not the render: a second Enter can come before the next one.
    if (!body.trim() || closed || unsentOf(threadId).sending) return;
    const text = body.trim();
    const me = personNow();
    const known = new Set(client.getQueryData<ThreadDetail>(['inquiry', threadId])?.messages.map((m) => m.id));
    let failed: string | null = null;
    let kept = 'unsentKept';
    change(threadId, { sending: true, error: null });
    try {
      await reply.mutateAsync({ body: text, designId: design?.id });
    } catch (failure) {
      if (!(await arrivedAfterAll(failure, known, text, me))) failed = sendErrorText(t, failure, voice);
      if (isUnclear(failure)) kept = 'unsentUnsure';
    }
    if (personNow() !== me) return;
    change(threadId, failed ? { sending: false, error: failed } : EMPTY);
    if (failed && onScreen !== threadId) {
      untell(threadId);
      told.set(threadId, showToast(t(`${voice}.${kept}`, { name: to }), 6000));
    }
  };

  return {
    body,
    design,
    error,
    sending,
    send,
    setBody: (value: string) => change(threadId, { body: value, error: null }),
    setDesign: (value: Unsent['design']) => change(threadId, { design: value }),
  };
}
