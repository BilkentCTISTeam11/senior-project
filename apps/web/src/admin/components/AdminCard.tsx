import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** Figma admin panel card: white, ink-200 hairline, 14 px radius, 17 px semibold title and optional subtitle. */
export function AdminCard({
  title,
  subtitle,
  actions,
  className,
  children,
}: {
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('rounded-[14px] border border-ink-200 bg-white p-5', className)} aria-label={title}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            {title && <h2 className="text-[17px] font-semibold text-ink-950">{title}</h2>}
            {subtitle && <p className="text-[13px] text-ink-500">{subtitle}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** Label + value pair inside a card (Figma "Mağaza adı / Atelier Mono"). */
export function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-[11px] font-semibold text-ink-500">{label}</dt>
      <dd className="break-words text-sm text-ink-950">{value ?? '—'}</dd>
    </div>
  );
}
