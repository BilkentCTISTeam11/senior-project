import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type NoticeTone = 'info' | 'success' | 'warning' | 'danger';

const tones: Record<NoticeTone, string> = {
  info: 'bg-ink-700 text-white',
  success: 'bg-success-600 text-white',
  warning: 'bg-warning-600 text-white',
  danger: 'bg-danger-600 text-white',
};

/** Figma symbol "Notice Banner": portal status, warning and error notices (tones Info/Success/Warning/Danger). */
export function NoticeBanner({
  tone = 'info',
  children,
  className,
}: {
  tone?: NoticeTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex min-h-[52px] items-center gap-3 rounded-[10px] px-4 py-3 text-[13px] font-medium',
        tones[tone],
        className,
      )}
    >
      <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-white/80" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
