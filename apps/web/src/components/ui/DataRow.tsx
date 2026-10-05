import { type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * Figma symbol "Data Row": list/table row for product, vendor and message summaries (thumbnail, copy, trailing status).
 * `stackTrailing`: on phones and small tablets the trailing block moves under the copy, for rows whose trailing
 * part is too wide to share a line with the title (it would otherwise squeeze the title to nothing).
 */
export function DataRow({
  title,
  meta,
  trailing,
  thumbnail,
  stackTrailing = false,
  className,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  thumbnail?: ReactNode;
  stackTrailing?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex min-h-[76px] items-center gap-4 border-b border-ink-200 bg-white px-4 py-3 last:border-b-0',
        stackTrailing && 'max-md:flex-wrap max-md:gap-y-2',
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
      {trailing && (
        <div
          className={cn(
            'shrink-0 text-xs font-medium text-ink-700',
            stackTrailing && 'max-md:w-full max-md:pl-[60px]',
          )}
        >
          {trailing}
        </div>
      )}
    </div>
  );
}
