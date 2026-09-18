import { type HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** Figma symbol "Box": outlined 12px-radius container. */
export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-card border border-ink-200 bg-white', className)} {...rest} />;
}

export function SectionLabel({ className, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={cn('px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500', className)}
      {...rest}
    />
  );
}
