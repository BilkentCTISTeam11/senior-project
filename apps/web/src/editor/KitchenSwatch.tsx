/**
 * CV3-05a5b (spec §4.3) — the thumbnail of a line option: a swatch painted with the option's `colourHex`, a CSS sheen and
 * a small inline SVG glyph per kind (front panel, handle bar / knob / gola / push, carcass box, worktop slab). No
 * request, and no SVG ids at all (no gradients, clip paths or `<use>`), so many swatches on one page never collide.
 */
import type { CSSProperties } from 'react';
import { cn } from '../lib/cn';
import type { PickerKind } from './kitchenPickerData';

/** Dark ink on a light swatch and the reverse (WCAG relative luminance of the hex colour). */
export function isLightHex(hex: string | undefined): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return true;
  const n = parseInt(m[1]!, 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255) > 0.4;
}

/** Which handle drawing an option id gets (by id prefix; unknown ids draw a bar). */
export function handleShape(id: string): 'bar' | 'knob' | 'gola' | 'push' {
  if (id.startsWith('knob')) return 'knob';
  if (id.startsWith('gola') || id.startsWith('profile')) return 'gola';
  if (id.startsWith('push')) return 'push';
  return 'bar';
}

function Glyph({ kind, id, stroke }: { kind: PickerKind; id: string; stroke: string }) {
  const common = { fill: 'none', stroke, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  return (
    <svg viewBox="0 0 32 32" className="absolute inset-0 size-full" aria-hidden="true" focusable="false" data-glyph={kind === 'handle' ? handleShape(id) : kind}>
      {kind === 'frontFinish' && (
        <>
          <rect x="7" y="5" width="18" height="22" rx="1.5" {...common} />
          <rect x="11" y="9" width="10" height="14" rx="1" {...common} opacity="0.55" />
        </>
      )}
      {kind === 'carcass' && (
        <>
          <rect x="6" y="6" width="20" height="20" rx="1.5" {...common} />
          <path d="M6 16h20M16 6v10" {...common} opacity="0.55" />
        </>
      )}
      {kind === 'worktop' && (
        <>
          <path d="M4 12h24l-3 6H7z" {...common} />
          <path d="M7 18v3h18v-3" {...common} opacity="0.55" />
        </>
      )}
      {kind === 'handle' && handleShape(id) === 'bar' && <path d="M8 16h16" {...common} strokeWidth={3} />}
      {kind === 'handle' && handleShape(id) === 'knob' && <circle cx="16" cy="16" r="4.5" {...common} strokeWidth={3} />}
      {kind === 'handle' && handleShape(id) === 'gola' && (
        <>
          <path d="M5 12h22" {...common} strokeWidth={2.4} />
          <path d="M5 16h22" {...common} opacity="0.45" />
        </>
      )}
      {kind === 'handle' && handleShape(id) === 'push' && <circle cx="16" cy="16" r="2" {...common} strokeDasharray="1 3" />}
    </svg>
  );
}

const SHEEN: CSSProperties = { backgroundImage: 'linear-gradient(135deg, rgba(255,255,255,0.35), rgba(255,255,255,0) 55%)' };

export function OptionSwatch({ kind, id, colourHex, className }: { kind: PickerKind; id: string; colourHex?: string; className?: string }) {
  const light = isLightHex(colourHex);
  return (
    <span
      aria-hidden="true"
      data-swatch={id}
      className={cn('relative block size-12 shrink-0 overflow-hidden rounded-lg ring-1 ring-ink-500', !colourHex && 'bg-ink-200', className)}
      style={{ ...(colourHex ? { backgroundColor: colourHex } : {}), ...SHEEN }}
    >
      <Glyph kind={kind} id={id} stroke={light ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.85)'} />
    </span>
  );
}
