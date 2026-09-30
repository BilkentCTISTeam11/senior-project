import { type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** Figma symbol "Data Row": list/table row for product, vendor and message summaries (thumbnail, copy, trailing status). */
export function DataRow({
  title,
  meta,
  trailing,
  thumbnail,
  className,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  thumbnail?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex min-h-[76px] items-center gap-4 border-b border-ink-200 bg-white px-4 py-3 last:border-b-0',
        className,
      )}
      {...rest}
    >
      <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-ink-100 text-ink-500">
        {thumbnail}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-ink-950">{title}</p>
        {meta && <p className="truncate text-xs text-ink-500">{meta}</p>}
      </div>
      {trailing && <div className="shrink-0 text-xs font-medium text-ink-700">{trailing}</div>}
    </div>
  );
}
