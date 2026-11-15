import { useEffect, useRef } from 'react';
import { Button } from '../../../components/ui/Button';

/**
 * A question asked in place before something that cannot be undone (cancel, replace, add as a round, refill a draft):
 * `role="alertdialog"`, the focus moved to its first choice when it opens and given back to where it was when it goes
 * (review minor: a keyboard or screen-reader user lands in the question and returns to the button that asked it). Where
 * the question takes the place of that button (cancel, replace, add), the caller focuses the button again when it
 * comes back; the element recorded here is the fallback for a button that stays on the page.
 * Both choices are equal in size; the texts are the caller's, and a missing one leaves its slot empty, never a key.
 */
export function ConfirmBox({
  testId,
  label,
  message,
  confirm,
  keep,
  onConfirm,
  onKeep,
  danger = false,
}: {
  testId: string;
  label: string | null;
  message: string | null;
  confirm: string | null;
  keep: string | null;
  onConfirm: () => void;
  onKeep: () => void;
  danger?: boolean;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    first.current?.focus();
    return () => {
      // Back to the control that opened the question, when it is still on the page.
      if (before?.isConnected) before.focus();
    };
  }, []);
  return (
    <div role="alertdialog" aria-label={label ?? undefined} aria-describedby={`${testId}-message`} data-testid={testId} className="space-y-3 rounded-[10px] border border-ink-950 p-3">
      <p id={`${testId}-message`} className="text-sm text-ink-950">{message}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Button ref={first} variant={danger ? 'danger' : 'primary'} className="min-h-11" onClick={onConfirm}>
          {confirm}
        </Button>
        <Button variant="secondary" className="min-h-11" onClick={onKeep}>
          {keep}
        </Button>
      </div>
    </div>
  );
}
