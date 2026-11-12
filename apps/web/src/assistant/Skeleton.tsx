/** Shimmering placeholders for the assistant while it works (tool running, searching, waiting for the answer).
 *  Decorative: the status text next to them carries the meaning. Shimmer is disabled by prefers-reduced-motion (styles.css). */
export function SkeletonBar({ className = 'h-3 w-full' }: { className?: string }) {
  return <span aria-hidden className={`skeleton-shimmer inline-block rounded-full ${className}`} />;
}

export function SkeletonLines({ lines = ['w-3/4', 'w-full', 'w-1/2'] }: { lines?: string[] }) {
  return (
    <div aria-hidden className="space-y-2 py-1">
      {lines.map((width, index) => (
        <div key={index} className={`skeleton-shimmer h-3 rounded-full ${width}`} />
      ))}
    </div>
  );
}
