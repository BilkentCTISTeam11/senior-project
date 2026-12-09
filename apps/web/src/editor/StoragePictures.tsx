/**
 * CV3-09m (09m3) — the small line drawings of the storage tool: the wardrobe type fronts of step 2 (Kapaklı, Sürgülü, Açık), the front-style
 * swatches of the Görünüm tab (düz, çerçeveli, oluklu, hasır) and the hub card pictures (gardırop, kitaplık, TV ünitesi, vestiyer). Plain
 * inline SVG, `currentColor` strokes and the app's ink fills, no external assets (about 3 kB of markup in all). They are decorative
 * (`aria-hidden`): the card or chip that holds one carries the name.
 */
import type { StoragePresetKey } from './storage';
import type { CustomDesignArt } from './customDesignTypes';

const L = { stroke: 'currentColor', strokeWidth: 2, fill: 'none', strokeLinejoin: 'round', strokeLinecap: 'round' } as const;
const THIN = { ...L, strokeWidth: 1.4 } as const;
const BODY = 'fill-ink-100';
const DOOR = 'fill-white';

const svg = (w: number, h: number, children: React.ReactNode, className = 'text-ink-950') => (
  <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={className} aria-hidden focusable="false">
    {children}
  </svg>
);

/** The wardrobe type of step 2, 72 × 100: hinged doors with handles, sliding panels on a rail, an open carcass with a rail and shelves. */
export function TypePicture({ type }: { type: StoragePresetKey }) {
  if (type === 'wardrobe-sliding') {
    return svg(
      72,
      100,
      <>
        <rect x="6" y="4" width="60" height="88" rx="2" className={BODY} {...L} />
        <line x1="6" y1="10" x2="66" y2="10" {...THIN} />
        <line x1="6" y1="86" x2="66" y2="86" {...THIN} />
        <rect x="9" y="12" width="29" height="72" className={DOOR} {...L} />
        <rect x="34" y="14" width="29" height="68" className={DOOR} {...L} opacity={0.9} />
        <line x1="31" y1="40" x2="31" y2="58" {...L} />
        <line x1="41" y1="40" x2="41" y2="58" {...L} />
        <path d="M18 50 h12 m-4 -4 l4 4 l-4 4" {...THIN} />
        <path d="M54 50 h-12 m4 -4 l-4 4 l4 4" {...THIN} />
        <line x1="10" y1="96" x2="62" y2="96" {...L} />
      </>,
    );
  }
  if (type === 'wardrobe-open') {
    return svg(
      72,
      100,
      <>
        <rect x="6" y="4" width="60" height="88" rx="2" className={BODY} {...L} />
        <line x1="12" y1="22" x2="60" y2="22" {...L} />
        {[20, 30, 40, 50].map((x) => (
          <path key={x} d={`M${x} 22 l-5 18 h10 z`} {...THIN} className={DOOR} />
        ))}
        <path d="M46 22 l-5 18 h10 z" {...THIN} className={DOOR} />
        <line x1="12" y1="56" x2="60" y2="56" {...L} />
        <line x1="12" y1="68" x2="60" y2="68" {...L} />
        <rect x="12" y="74" width="48" height="12" {...THIN} className={DOOR} />
        <line x1="30" y1="80" x2="42" y2="80" {...L} />
        <line x1="10" y1="96" x2="62" y2="96" {...L} />
      </>,
    );
  }
  return svg(
    72,
    100,
    <>
      <rect x="6" y="4" width="60" height="88" rx="2" className={BODY} {...L} />
      <rect x="9" y="7" width="26" height="82" className={DOOR} {...L} />
      <rect x="37" y="7" width="26" height="82" className={DOOR} {...L} />
      <circle cx="31" cy="50" r="1.8" fill="currentColor" />
      <circle cx="41" cy="50" r="1.8" fill="currentColor" />
      <line x1="10" y1="96" x2="62" y2="96" {...L} />
    </>,
  );
}

export type FrontStyleKey = 'flat' | 'shaker' | 'fluted' | 'cane';

/** One door leaf in a front style, 28 × 36: plain, a framed panel (çerçeveli), vertical grooves (oluklu), woven cane (hasır). */
export function FrontStylePicture({ style, className }: { style: string; className?: string }) {
  const known = style === 'flat' || style === 'shaker' || style === 'fluted' || style === 'cane';
  return (
    <svg width="22" height="28" viewBox="0 0 28 36" className={className} aria-hidden focusable="false" data-testid={`front-style-${style}`}>
      <rect x="2" y="2" width="24" height="32" rx="1.5" fill="currentColor" fillOpacity={0.1} stroke="currentColor" strokeWidth={2} />
      {style === 'shaker' && <rect x="7" y="7" width="14" height="22" fill="none" stroke="currentColor" strokeWidth={1.6} />}
      {style === 'fluted' &&
        [8, 12, 16, 20].map((x) => <line key={x} x1={x} y1="5" x2={x} y2="31" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />)}
      {style === 'cane' && (
        <g stroke="currentColor" strokeWidth={1.1} strokeLinecap="round" opacity={0.85}>
          {[10, 16, 22].map((v) => (
            <g key={v}>
              <line x1="5" y1={v} x2="23" y2={v} />
              <line x1={v - 2} y1="5" x2={v - 2} y2="31" />
            </g>
          ))}
          <line x1="5" y1="28" x2="23" y2="28" />
        </g>
      )}
      {!known && <line x1="9" y1="18" x2="19" y2="18" stroke="currentColor" strokeWidth={1.6} />}
    </svg>
  );
}

/** The hub card pictures, 56 × 56: the storage types. The kitchen and the wall designs keep their glyph (this returns null for them). */
export function HubPicture({ art }: { art: CustomDesignArt }) {
  if (art === 'wardrobe') {
    return svg(
      56,
      56,
      <>
        <rect x="9" y="4" width="38" height="46" rx="2" className={BODY} {...L} />
        <rect x="11.5" y="6.5" width="16" height="41" className={DOOR} {...THIN} />
        <rect x="28.5" y="6.5" width="16" height="41" className={DOOR} {...THIN} />
        <circle cx="25" cy="28" r="1.4" fill="currentColor" />
        <circle cx="31" cy="28" r="1.4" fill="currentColor" />
        <line x1="12" y1="53" x2="44" y2="53" {...L} />
      </>,
      'text-emerald-700',
    );
  }
  if (art === 'bookcase') {
    return svg(
      56,
      56,
      <>
        <rect x="8" y="4" width="40" height="48" rx="2" className={BODY} {...L} />
        <line x1="8" y1="20" x2="48" y2="20" {...L} />
        <line x1="8" y1="36" x2="48" y2="36" {...L} />
        <rect x="12" y="9" width="5" height="11" {...THIN} className={DOOR} />
        <rect x="18" y="7" width="5" height="13" {...THIN} className={DOOR} />
        <rect x="24" y="10" width="6" height="10" {...THIN} className={DOOR} />
        <rect x="34" y="25" width="5" height="11" {...THIN} className={DOOR} />
        <rect x="40" y="27" width="4" height="9" {...THIN} className={DOOR} />
        <rect x="12" y="41" width="10" height="11" {...THIN} className={DOOR} />
        <line x1="12" y1="53" x2="44" y2="53" {...L} />
      </>,
      'text-emerald-700',
    );
  }
  if (art === 'tv') {
    return svg(
      56,
      56,
      <>
        <rect x="12" y="8" width="32" height="20" rx="1.5" {...L} className={DOOR} />
        <line x1="28" y1="28" x2="28" y2="32" {...L} />
        <rect x="4" y="32" width="48" height="16" rx="2" className={BODY} {...L} />
        <line x1="28" y1="32" x2="28" y2="48" {...THIN} />
        <rect x="7" y="35" width="18" height="10" {...THIN} className={DOOR} />
        <rect x="31" y="35" width="18" height="10" {...THIN} className={DOOR} />
        <line x1="8" y1="52" x2="8" y2="48" {...L} />
        <line x1="48" y1="52" x2="48" y2="48" {...L} />
      </>,
      'text-emerald-700',
    );
  }
  if (art === 'vestiyer') {
    return svg(
      56,
      56,
      <>
        <rect x="6" y="5" width="44" height="9" rx="1.5" className={BODY} {...L} />
        <path d="M15 14 v7 m0 0 a3 3 0 1 1 3 3 M28 14 v7 m0 0 a3 3 0 1 1 3 3 M41 14 v7 m0 0 a3 3 0 1 1 3 3" {...THIN} />
        <rect x="8" y="36" width="40" height="8" rx="1.5" className={BODY} {...L} />
        <line x1="12" y1="44" x2="12" y2="52" {...L} />
        <line x1="44" y1="44" x2="44" y2="52" {...L} />
        <path d="M16 36 v-3 h9 l2 3 M32 36 v-3 h9 l2 3" {...THIN} />
      </>,
      'text-emerald-700',
    );
  }
  return null;
}
