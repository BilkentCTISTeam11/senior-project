import { describe, expect, it } from 'vitest';

/** CV3-05a3 review a11y M6 (WCAG 1.4.3): the text colours of the kitchen surfaces reach 4.5:1 on the paper they sit on. */
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (path: URL, encoding: string) => string };
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const sources = import.meta.glob('./Kitchen*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const token = (name: string) => css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`))![1]!;
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const SOURCES = ['KitchenSheet', 'KitchenModuleSheet', 'KitchenControls', 'KitchenPlanPicker', 'KitchenTargetList', 'KitchenModulePicker', 'KitchenModuleGlyph', 'KitchenModuleList', 'KitchenMemberToolbar', 'KitchenAnnouncer', 'KitchenOptionPicker', 'KitchenLookRow', 'KitchenEstimateChip'];
const sourceOf = (name: string) => sources[`./${name}.tsx`]!;

describe('kitchen text contrast', () => {
  it('the warning text token and ink-700 reach 4.5:1 on ink-50, white and ink-100', () => {
    for (const bg of [token('ink-50'), '#ffffff', token('ink-100')]) {
      expect(ratio(token('warning-700'), bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(token('ink-700'), bg)).toBeGreaterThanOrEqual(4.5);
    }
    // white on the emerald chip (a narrow pass: do not lighten it).
    expect(ratio('#ffffff', token('emerald-500'))).toBeGreaterThanOrEqual(4.5);
  });

  it('no kitchen text uses warning-600 or ink-500, and the plan picker never dims a working button with opacity', () => {
    for (const file of SOURCES) {
      const source = sourceOf(file);
      expect(source, `${file} warning-600`).not.toMatch(/text-warning-600/);
      expect(source, `${file} ink-500`).not.toMatch(/text-ink-500/);
    }
    expect(sourceOf('KitchenPlanPicker')).not.toMatch(/opacity-60/);
  });

  it('the picker dims only the swatch and the name of an unavailable card, never the button or its reason (a11y M3)', () => {
    const source = sourceOf('KitchenOptionPicker');
    expect(source).not.toMatch(/opacity-50/);
    expect(source.match(/opacity-60/g)).toHaveLength(2);
    expect(source).toMatch(/c\.disabled && 'cursor-not-allowed',/);
    // The reason text stays ink-700 (9:1 on white).
    expect(ratio(token('ink-700'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('the module picker dims only the glyph and the name of an unavailable card, never the button, price, size or reason (05a5c)', () => {
    const source = sourceOf('KitchenModulePicker');
    expect(source).not.toMatch(/opacity-50/);
    expect(source.match(/opacity-60/g)).toHaveLength(2);
    expect(source).toMatch(/disabled && 'cursor-not-allowed',/);
    // Text on the selected tab and on the cards: white on emerald-500, ink-700 on white / ink-100 (the glyph box).
    expect(ratio('#ffffff', token('emerald-500'))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('ink-700'), token('ink-100'))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('ink-700'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    // The badge's text token on white (its own tint is 10 % of the same hue).
    expect(ratio(token('warning-700'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('estimate surfaces (CV3-05a5d)', () => {
  it('the CostSheet estimate group uses only ink-700/ink-950 text, never ink-500 or warning-600', async () => {
    const raw = (await import('./sheets/CostSheet.tsx?raw')).default as string;
    const group = raw.slice(raw.indexOf('export function KitchenEstimateGroup'));
    expect(group).not.toMatch(/text-ink-500|text-warning-600|opacity-/);
    expect(group).toMatch(/text-ink-700/);
  });
});
