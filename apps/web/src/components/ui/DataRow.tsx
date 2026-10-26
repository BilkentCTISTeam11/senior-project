import { type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * Figma symbol "Data Row": list/table row for product, vendor and message summaries (thumbnail, copy, trailing status).
 * `stackTrailing`: for rows whose trailing part is wide (badges and actions). The title keeps room for a typical
 * name and the trailing block moves to its own line when both do not fit, at any width, instead of cutting the
 * name short; on phones and small tablets it always sits under the copy.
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
        stackTrailing && 'flex-wrap gap-y-2',
        className,
      )}
      {...rest}
    >
      <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-ink-100 text-ink-500">
        {thumbnail}
      </div>
      <div className={cn('min-w-0 flex-1', stackTrailing && 'md:min-w-[16rem]')}>
        <p className={cn('text-sm font-semibold text-ink-950', stackTrailing ? 'line-clamp-2 break-words' : 'truncate')}>{title}</p>
        {meta && <p className="truncate text-xs text-ink-500">{meta}</p>}
      </div>
      {trailing && (
        <div
          className={cn(
            'shrink-0 text-xs font-medium text-ink-700',
            stackTrailing && 'ml-auto max-md:ml-0 max-md:w-full max-md:pl-[60px]',
          )}
        >
          {trailing}
        </div>
      )}
    </div>
  );
}
