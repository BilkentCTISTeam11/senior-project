import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type ChipTone = 'warning' | 'success' | 'danger' | 'neutral' | 'info';

const tones: Record<ChipTone, string> = {
  warning: 'bg-[#fcf0cc] text-[#b86e14]',
  success: 'bg-emerald-100 text-[#1a8552]',
  danger: 'bg-[#fde6e3] text-danger-600',
  neutral: 'bg-ink-100 text-ink-700',
  info: 'bg-copper-100 text-ink-900',
};

/** Figma admin "Chip": status pill in tables (İncelenecek, Aktif, Reddedildi, Askıya alındı…). */
export function StatusChip({ tone, children, className }: { tone: ChipTone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full px-3 py-[7px] text-xs font-semibold',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
