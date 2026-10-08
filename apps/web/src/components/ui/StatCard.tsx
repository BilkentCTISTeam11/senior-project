import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** Figma symbol "Stat Card": summary metric card for portal dashboards. */
export function StatCard({
  label,
  value,
  hint,
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-h-[120px] flex-col items-start gap-2 rounded-[var(--radius-card)] border border-ink-200 bg-white p-5',
        className,
      )}
    >
      <p className="text-xs font-medium text-ink-500">{label}</p>
      <p className="text-[26px] font-semibold leading-9 text-ink-950">{value}</p>
      {hint && <p className="text-xs text-ink-500">{hint}</p>}
    </div>
  );
}
