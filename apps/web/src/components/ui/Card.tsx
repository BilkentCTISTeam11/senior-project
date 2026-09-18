import { type HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** Figma "Box" / surface card: ink-50 surface with an ink-200 hairline, 12 px radius. */
export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-xl border border-ink-200 bg-ink-50', className)} {...rest} />;
}

/** Emerald section heading used inside forms and lists (Figma "Firma bilgileri", "Mağaza konumları"). */
export function SectionLabel({ className, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-[13px] font-semibold text-emerald-600', className)} {...rest} />;
}
