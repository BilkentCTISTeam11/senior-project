import { cn } from '../../lib/cn';

/** Figma "AuthCard" logo tile: 40 px emerald square with a white "R". */
export function BrandMark({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        'flex size-10 items-center justify-center rounded-xl bg-emerald-500 text-lg font-bold text-white',
        className,
      )}
    >
      R
    </div>
  );
}
