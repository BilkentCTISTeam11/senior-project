import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** True once `element` has scrolled up behind the app header; never where IntersectionObserver is missing. */
function useScrolledPast(element: HTMLElement | null) {
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    // The AppLayout header: 72px (md+) or 56px, plus its border.
    const header = window.matchMedia?.('(min-width: 768px)').matches ? 73 : 57;
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) setPast(!last.isIntersecting);
      },
      // The huge bottom margin keeps "still below the screen" counting as visible.
      { rootMargin: `-${header}px 0px 100000px 0px` },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return past;
}

/**
 * The slim reminder of the product under the app header, shown while its title block (`watch`) is scrolled away.
 * Fixed, so it shifts nothing; hidden from pointer, tab order and screen readers until shown.
 */
export function ProductMiniHeader({
  watch,
  image,
  name,
  price,
  action,
}: {
  watch: HTMLElement | null;
  image: string | undefined;
  name: string;
  price: ReactNode;
  action: ReactNode;
}) {
  const shown = useScrolledPast(watch);
  return (
    <div
      data-testid="product-mini-header"
      inert={!shown}
      aria-hidden={!shown}
      className={cn(
        'fixed inset-x-0 top-[57px] z-10 border-b border-ink-200 bg-ink-50/95 backdrop-blur md:top-[73px]',
        'motion-safe:transition-[opacity,visibility] motion-safe:duration-150',
        shown ? 'visible opacity-100' : 'invisible opacity-0',
      )}
    >
      <div className="mx-auto flex h-12 w-full max-w-[1920px] items-center gap-3 px-4 md:px-16">
        {image && <img src={image} alt="" className="size-8 shrink-0 rounded-md object-cover" />}
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</p>
        <p className="shrink-0 text-sm font-semibold">{price}</p>
        {action && <div className="hidden shrink-0 md:block">{action}</div>}
      </div>
    </div>
  );
}
