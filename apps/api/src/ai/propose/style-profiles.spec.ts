import { describe, expect, it } from 'vitest';
import { ENRICH_COLOURS, ENRICH_MATERIALS } from '../enrich/vocab';
import { DEFAULT_STYLE_VOCABULARY } from './vocabulary';
import { mergedProfile, STYLE_PROFILES, styleProfileOf } from './style-profiles';

describe('RD-3 style profiles', () => {
  it('has exactly one profile per curated style', () => {
    expect(Object.keys(STYLE_PROFILES).sort()).toEqual([...DEFAULT_STYLE_VOCABULARY].sort());
  });

  it.each(Object.entries(STYLE_PROFILES))('%s: values come from the closed vocabularies, lists are non-empty and not self-contradicting', (_style, p) => {
    for (const c of [...p.colours, ...p.avoidColours]) expect(ENRICH_COLOURS, c).toContain(c);
    for (const m of [...p.materials, ...p.avoidMaterials]) expect(ENRICH_MATERIALS, m).toContain(m);
    expect(p.colours.length).toBeGreaterThanOrEqual(4);
    expect(p.materials.length).toBeGreaterThanOrEqual(4);
    expect(p.avoidColours.length + p.avoidMaterials.length).toBeGreaterThan(0);
    expect(p.colours.filter((c) => p.avoidColours.includes(c))).toEqual([]);
    expect(p.materials.filter((m) => p.avoidMaterials.includes(m))).toEqual([]);
    for (const list of [p.colours, p.materials, p.avoidColours, p.avoidMaterials]) expect(new Set(list).size).toBe(list.length);
  });

  it('japandi matches the owner example', () => {
    const p = styleProfileOf('Japandi')!;
    expect(p.colours).toEqual(['bej', 'krem', 'kum', 'ekru', 'açık meşe', 'doğal meşe', 'doğal ahşap', 'kırık beyaz', 'antrasit']);
    expect(p.materials).toEqual(['meşe', 'ahşap', 'keten', 'pamuk', 'rattan', 'bambu', 'jüt', 'seramik', 'taş', 'hasır']);
    expect(p.avoidMaterials).toEqual(expect.arrayContaining(['kadife', 'akrilik', 'plastik']));
    // `krom` is a colour token in the catalogue vocabulary (not a material), so it lives in avoidColours
    expect(p.avoidColours).toEqual(expect.arrayContaining(['altın', 'krom']));
  });

  it('an unknown style has no profile and an empty merge', () => {
    expect(styleProfileOf('hologram')).toBeNull();
    expect(styleProfileOf('constructor')).toBeNull();
    expect(mergedProfile(['hologram'])).toEqual({ colours: [], materials: [], avoidColours: [], avoidMaterials: [] });
  });

  it('merging keeps a value one style prefers out of the other style\'s avoid list', () => {
    const merged = mergedProfile(['japandi', 'endüstriyel']);
    expect(merged.colours).toContain('antrasit');
    expect(merged.materials).toContain('metal');
    for (const c of merged.colours) expect(merged.avoidColours).not.toContain(c);
    for (const m of merged.materials) expect(merged.avoidMaterials).not.toContain(m);
  });
});
