import { useRef, useState } from 'react';
import { showToast, useToastStore } from '../../components/ui/Toast';

/** A notice is a sentence or two to read. */
const NOTICE_MS = 8000;

/** A short confirmation. Of several in a row only the last one is shown, not one on the other. */
export function confirmOnce(text: string) {
  const { toasts, dismiss } = useToastStore.getState();
  for (const i of toasts) if (i.message === text) dismiss(i.id);
  showToast(text);
}

/**
 * What happened on the board, told in two places: above the board, where it stays until it is closed, and in a toast, which is seen from any card.
 * Only the toast is announced. On a phone it would lie over the buttons of an open delete question, so it waits until that is closed.
 */
export function useNotices() {
  const [notice, setNotice] = useState<string | null>(null);
  const question = useRef(false);
  const held = useRef<string | null>(null);
  const last = useRef<string | null>(null);
  const toast = (text: string) => {
    last.current = text;
    if (question.current) held.current = text;
    else showToast(text, NOTICE_MS);
  };
  return {
    notice,
    toast,
    tell: (text: string) => {
      setNotice(text);
      toast(text);
    },
    clear: () => {
      held.current = null;
      setNotice(null);
    },
    /** The question before a delete opens or closes. */
    onQuestion: (open: boolean) => {
      question.current = open;
      if (open) {
        const { toasts, dismiss } = useToastStore.getState();
        const shown = toasts.find((i) => i.message === last.current);
        if (!shown) return;
        held.current = shown.message;
        dismiss(shown.id);
      } else if (held.current !== null) {
        showToast(held.current, NOTICE_MS);
        held.current = null;
      }
    },
  };
}
