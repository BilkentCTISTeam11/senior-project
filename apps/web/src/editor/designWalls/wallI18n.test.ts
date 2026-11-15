import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';

const flatten = (o: unknown, prefix = ''): string[] =>
  o !== null && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k)) : [prefix];
const lookup = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((acc, k) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[k] : undefined), o);

describe('LV-8f i18n (tr / en, spec section 7)', () => {
  const trKeys = flatten((tr as { editor: { design: unknown } }).editor.design, 'editor.design');
  const enKeys = flatten((en as { editor: { design: unknown } }).editor.design, 'editor.design');

  it('tr and en hold exactly the same editor.design keys (and the placement text)', () => {
    expect([...trKeys].sort()).toEqual([...enKeys].sort());
    expect(Object.keys((tr as { editor: { placement: object } }).editor.placement)).toEqual(Object.keys((en as { editor: { placement: object } }).editor.placement));
  });

  it('the Turkish strings of spec section 7 are there verbatim', () => {
    const t = (k: string) => lookup(tr, `editor.design.${k}`);
    expect(t('wall.all')).toBe('Tüm duvar');
    expect(t('wall.ceilingToFloor')).toBe('Tavandan zemine');
    expect(t('wall.ids')).toBe('Duvarlar numaralanıyor');
    expect(t('wall.lining')).toBe('Kalınlaştır');
    expect(t('wall.liningEffect')).toBe('Oda {{cm}} cm daralır');
    expect(t('wall.niche')).toBe('Niş');
    expect(t('wall.nicheEffect')).toBe('Niş duvar içine açılır');
    expect(t('newWall.add')).toBe('Yeni duvar');
    expect(t('newWall.hanging')).toBe('Asılı');
    expect(t('joinery.add')).toBe('Dolap / ünite');
    expect(t('joinery.unpriced')).toBe('Fiyatlandırılmaz, yalnızca tasarım kutusu');
    expect(['tv-unit', 'wardrobe', 'shelving', 'bench', 'custom'].every((k) => typeof t(`joinery.type.${k}`) === 'string')).toBe(true);
  });

  it('every editor.design / placement key the new files use exists in both languages', () => {
    const dirs = [join(__dirname), join(__dirname, '../three')];
    const files = dirs.flatMap((d) => readdirSync(d).filter((f) => /^(DesignWalls|WallStrip|WallZonesToolbar|wallText|DesignWallZones)\w*\.tsx?$/.test(f) && !f.includes('.test.')).map((f) => join(d, f)));
    expect(files.length).toBeGreaterThan(4);
    const used = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/['`"](editor\.(?:design|placement)\.[A-Za-z0-9_.]+)['`"]/g)) used.add(m[1]!);
    for (const key of used) {
      for (const [name, locale] of [['tr', tr], ['en', en]] as const) expect(lookup(locale, key), `${name}: ${key}`).toBeDefined();
    }
    expect(used.size).toBeGreaterThan(30);
  });

  it('the refusal texts of the wall codes exist (the engine message is the fallback, tr/en have their own)', () => {
    for (const code of ['WALL_ZONE_NICHE_TOO_DEEP', 'WALL_ZONE_NICHE_OVER_OPENING', 'WALL_ZONE_BLOCKS_OPENING', 'NEW_WALL_OVERLAPS_SOLID', 'NEW_WALL_BLOCKS_OPENING', 'JOINERY_OVERLAPS_JOINERY', 'JOINERY_OVER_OPENING', 'JOINERY_ITEM_OVERLAP', 'JOINERY_RUN_OVERLAP', 'DESIGN_ZONE_OVERLAPS_ZONE']) {
      expect(lookup(tr, `editor.issues.${code}`), code).toBeDefined();
      expect(lookup(en, `editor.issues.${code}`), code).toBeDefined();
    }
  });
});

describe('LV-8k i18n (tr / en)', () => {
  const trKeys = flatten((tr as { editor: { wallThickness: unknown } }).editor.wallThickness, 'editor.wallThickness');
  const enKeys = flatten((en as { editor: { wallThickness: unknown } }).editor.wallThickness, 'editor.wallThickness');

  it('tr and en hold exactly the same editor.wallThickness keys; the Turkish title is "Duvar kalınlığı"', () => {
    expect([...trKeys].sort()).toEqual([...enKeys].sort());
    expect(lookup(tr, 'editor.wallThickness.title')).toBe('Duvar kalınlığı');
    expect(lookup(tr, 'editor.wallThickness.default')).toBe('Varsayılan ({{cm}} cm)');
  });

  it('every editor.wallThickness key the field and its hook use exists in both languages', () => {
    const files = ['WallThicknessField.tsx', 'useWallThickness.ts'].map((f) => join(__dirname, f));
    const used = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/['`"](editor\.wallThickness\.[A-Za-z0-9_.]+)['`"]/g)) used.add(m[1]!);
    expect(used.size).toBeGreaterThan(8);
    for (const key of used) for (const [name, locale] of [['tr', tr], ['en', en]] as const) expect(lookup(locale, key), `${name}: ${key}`).toBeDefined();
  });

  it('the niche limit text reads the wall\'s own number, never a constant (no hard-coded "8 cm")', () => {
    for (const locale of [tr, en]) {
      const text = lookup(locale, 'editor.issues.WALL_ZONE_NICHE_TOO_DEEP') as string;
      expect(text).toContain('{{maxCm}}');
      expect(text).not.toMatch(/\b8 cm/);
    }
  });
});
