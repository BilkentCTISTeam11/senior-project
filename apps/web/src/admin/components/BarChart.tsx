import { useState } from 'react';
import { cn } from '../../lib/cn';

export interface Bar {
  key: string;
  /** Axis label (shown on some bars when there are many). */
  label: string;
  value: number;
  /** Tooltip lines: the bar's own value first, then any context. */
  details: string[];
}

/**
 * A single-series column chart for the admin console (A16 trend, A26 cost trend). One copper hue (validated
 * against the white card surface), 4 px rounded tops anchored to the baseline, a 2 px gap between columns,
 * three recessive grid lines, a hover/focus tooltip per column and the same numbers as a table for screen
 * readers. One series, so no legend: the card title names it.
 */
export function BarChart({ bars, caption, height = 220, format = (n) => n.toLocaleString('tr-TR'), emptyNote }: { bars: Bar[]; caption: string; height?: number; format?: (n: number) => string; emptyNote?: string }) {
  const [active, setActive] = useState<string | null>(null);
  const max = Math.max(0, ...bars.map((b) => b.value));
  const top = max === 0 ? 1 : niceCeil(max);
  const labelEvery = Math.max(1, Math.ceil(bars.length / 8));
  const current = bars.find((b) => b.key === active);

  return (
    <figure className="relative">
      <div className="flex gap-3">
        {/* y-axis */}
        <div className="flex w-10 flex-col justify-between text-right text-[11px] text-ink-500" style={{ height }} aria-hidden>
          <span>{format(top)}</span>
          <span>{format(Math.round(top / 2))}</span>
          <span>0</span>
        </div>
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col justify-between" style={{ height }} aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className={cn('border-t', i === 2 ? 'border-ink-300' : 'border-dashed border-ink-200')} />
            ))}
          </div>
          <div className="relative flex items-end gap-[2px]" style={{ height }} onMouseLeave={() => setActive(null)}>
            {bars.map((b) => (
              <button
                key={b.key}
                type="button"
                aria-label={b.details.join(' · ')}
                onMouseEnter={() => setActive(b.key)}
                onFocus={() => setActive(b.key)}
                onBlur={() => setActive(null)}
                className="group flex h-full min-w-0 flex-1 items-end focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-copper-500"
              >
                <span
                  className={cn('block w-full rounded-t-[4px] transition-colors', active === b.key ? 'bg-copper-600' : 'bg-copper-500', b.value === 0 && 'bg-ink-200')}
                  style={{ height: b.value === 0 ? 2 : Math.max(3, (b.value / top) * height) }}
                />
              </button>
            ))}
          </div>
          <div className="mt-2 flex gap-[2px] text-[11px] text-ink-500" aria-hidden>
            {bars.map((b, i) => (
              <span key={b.key} className="relative h-4 min-w-0 flex-1">
                {i % labelEvery === 0 && <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{b.label}</span>}
              </span>
            ))}
          </div>
          {current && (
            <div
              role="status"
              className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-lg border border-ink-200 bg-white px-3 py-2 text-xs shadow-md"
              style={{ left: `${((bars.indexOf(current) + 0.5) / bars.length) * 100}%`, top: 0 }}
            >
              {current.details.map((line, i) => (
                <p key={i} className={i === 0 ? 'font-semibold text-ink-950' : 'text-ink-700'}>
                  {line}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
      {max === 0 && emptyNote && <p className="mt-2 text-xs text-ink-500">{emptyNote}</p>}
      <figcaption className="sr-only">{caption}</figcaption>
      {/* Wrapped so the hidden table's width is clipped here; on its own it widens the page on phones. */}
      <div className="sr-only">
        <table>
          <caption>{caption}</caption>
          <tbody>
            {bars.map((b) => (
              <tr key={b.key}>
                <th scope="row">{b.label}</th>
                <td>{b.details.join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

/** The first round step (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10ⁿ) at or above the value, so the top grid line reads cleanly. */
function niceCeil(n: number): number {
  const exp = Math.pow(10, Math.floor(Math.log10(n)));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (step * exp >= n) return step * exp;
  return 10 * exp;
}
