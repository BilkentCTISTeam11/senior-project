import { AlertTriangle } from 'lucide-react';

/**
 * The overrun mark on the price pill. It hangs off the pill's corner, so the pill keeps its size on a phone; the sentence
 * itself is in the price button's accessible name.
 */
export function BudgetPillMark({ text }: { text: string }) {
  return (
    <span aria-hidden title={text} data-testid="budget-over-mark" className="pointer-events-none absolute -left-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-warning-600 text-white ring-2 ring-ink-50">
      <AlertTriangle className="size-3" />
    </span>
  );
}
