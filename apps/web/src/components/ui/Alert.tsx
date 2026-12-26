import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';

type Tone = 'info' | 'success' | 'warning' | 'danger';

const tones: Record<Tone, string> = {
  info: 'border-ink-200 bg-ink-100 text-ink-900',
  success: 'border-success-600/30 bg-success-600/10 text-success-600',
  warning: 'border-warning-600/30 bg-warning-600/10 text-warning-600',
  danger: 'border-danger-600/30 bg-danger-600/10 text-danger-600',
};

/** `quiet`: the same text is announced somewhere else (a toast), so this one is not a live region. */
export function Alert({ tone = 'info', children, className, quiet }: { tone?: Tone; children: ReactNode; className?: string; quiet?: boolean }) {
  return (
    <div role={quiet ? undefined : tone === 'danger' ? 'alert' : 'status'} className={cn('rounded-xl border px-4 py-3 text-sm', tones[tone], className)}>
      {children}
    </div>
  );
}
