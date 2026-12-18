import { describe, expect, it } from 'vitest';
import { World } from './__fixtures__/world';
import { backfillCore, dropOutOfScopeSlots, type BackfillInput } from './room-core';
import { mergeScope, parseUserScope } from './scope-guard';
import { briefPrefix, briefStage, type Brief } from './stages/brief';

const world = new World();
const slot = (category: string, over: Record<string, unknown> = {}) => ({ category, surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] as string[], ...over });
const brief = (slots: ReturnType<typeof slot>[], over: Partial<Brief> = {}): Brief => ({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: [] }, lighting: 'DAYLIGHT', baseboard: true,
  budgetShare: { floor: 1, wall: 1, ceiling: 1, openings: 1, lighting: 1, furniture: 1, appliance: 1, textile: 1 }, summary: 's', unmet: [],
  slots: slots as Brief['slots'], ...over,
});
const input = (over: Partial<BackfillInput> = {}): BackfillInput => ({ room: world.room, existingCategories: new Set(), pinnedCategories: new Set(), maxNewItems: 30, floorItems: 9, ...over });
const cats = (b: Brief) => b.slots.map((s) => s.category);
const sorted = (s: ReadonlySet<string>) => [...s].sort();

describe('parseUserScope: exclusions and keeps', () => {
  it.each([
    ['TV ünitesi ve perde ekleme, duvara ve zemine dokunma.', ['perde', 'tv-unitesi'], ['FLOOR', 'WALL']],
    ['Zemini koru.', [], ['FLOOR']],
    ['Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.', [], ['FLOOR']],
    ['perde istemiyorum', ['perde'], []],
    ['Halı ekle ve TV ünitesi ekleme', ['tv-unitesi'], []],
    ['Duvarlar olduğu gibi kalsın', [], ['WALL']],
    ["Don't add a TV unit or a curtain.", ['perde', 'tv-unitesi'], []],
    ['Do not touch the walls, keep the floor.', [], ['FLOOR', 'WALL']],
    ['No curtains please', ['perde'], []],
    ['Leave the floor as is', [], ['FLOOR']],
  ])('%s', (text, categories, surfaces) => {
    const s = parseUserScope(text);
    expect(sorted(s.excludedCategories).filter((c) => c !== 'televizyon')).toEqual(categories);
    expect(sorted(s.keptSurfaces)).toEqual(surfaces);
  });

  it('does not act on positive or unrelated text (conservative)', () => {
    for (const text of ['Salonumu modern ve ferah yap', 'TV ünitesi ve perde ekle', 'Zemini değiştir, duvarları boya', 'Add a rug and repaint the walls', 'Perde olsun', '', 'Make it nicer, keep it cozy']) {
      const s = parseUserScope(text);
      expect([text, sorted(s.excludedCategories), sorted(s.keptSurfaces)]).toEqual([text, [], []]);
    }
  });
  it('a positive verb ends the walk: a later exclusion does not reach an earlier ask', () => {
    const s = parseUserScope('Perde ekle, tv ünitesi ekleme');
    expect(s.excludedCategories.has('perde')).toBe(false);
    expect(s.excludedCategories.has('tv-unitesi')).toBe(true);
  });
});

describe('parseUserScope: narrow scope', () => {
  it.each(['Mevcut eşyalarımı taşıma, sadece bir halı öner.', 'only a rug please', 'Just a coffee table', 'Yalnızca perde ekle', 'sadece duvarları boya'])('%s is narrow', (text) => {
    expect(parseUserScope(text).narrow).toBe(true);
  });
  it.each(['Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.', 'Salonu baştan tasarla', 'Japandi olsun, 90 bin TL yi geçme', 'Sadece sehpa değil, komple salonu tasarla', 'Not just a rug, the whole room'])('%s is not narrow', (text) => {
    expect(parseUserScope(text).narrow).toBe(false);
  });
});

describe('mergeScope', () => {
  it('unions the model reading with the text parse and never lifts a restriction', () => {
    const text = parseUserScope('Zemini koru.');
    const m = mergeScope(text, { categories: ['perde'], surfaces: ['WALL'], scope: 'specific' });
    expect(sorted(m.excludedCategories)).toEqual(['perde']);
    expect(sorted(m.keptSurfaces)).toEqual(['FLOOR', 'WALL']);
    expect(m.narrow).toBe(true);
    const lifted = mergeScope(parseUserScope('only a rug'), { categories: [], surfaces: [], scope: 'whole_room' });
    expect(lifted.narrow).toBe(true);
    expect(mergeScope(text, undefined)).toBe(text);
  });
});

describe('backfillCore honours the user scope', () => {
  const sparse = () => brief([slot('kanepe', { named: true })]);
  it('adds no excluded category and no finish slot for a kept surface', () => {
    const r = backfillCore(sparse(), input({ excludedCategories: new Set(['tv-unitesi', 'perde']), keptSurfaces: new Set(['WALL', 'FLOOR']) }));
    expect(cats(r.brief)).not.toEqual(expect.arrayContaining(['tv-unitesi']));
    for (const c of ['tv-unitesi', 'perde', 'boya', 'duvar-kagidi', 'parke']) expect(cats(r.brief)).not.toContain(c);
    expect(cats(r.brief)).toEqual(expect.arrayContaining(['sehpa', 'hali']));
    expect(r.skipped.excluded).toBeGreaterThan(0);
  });
  it('without a scope it still completes the room (flag-on behaviour unchanged)', () => {
    expect(cats(backfillCore(sparse(), input()).brief)).toEqual(expect.arrayContaining(['tv-unitesi', 'boya', 'parke']));
  });
  it('never fills a surface that already has a finish product, but fills a bare one', () => {
    const r = backfillCore(sparse(), input({ finishedSurfaces: new Set(['FLOOR']) }));
    expect(cats(r.brief)).not.toContain('parke');
    expect(cats(r.brief)).toContain('boya');
    expect(r.skipped.existingFinish).toBe(1);
  });
  it('an excluded first choice falls to the next category of the entry', () => {
    const r = backfillCore(sparse(), input({ excludedCategories: new Set(['plafonyer']) }));
    expect(cats(r.brief)).toContain('avize-sarkit');
    expect(cats(r.brief)).not.toContain('plafonyer');
  });
});

describe('dropOutOfScopeSlots', () => {
  const scope = { excludedCategories: new Set(['perde']), keptSurfaces: new Set(['FLOOR']) };
  it('drops unnamed excluded categories and finishes of kept surfaces; named slots stay', () => {
    const b = brief([slot('hali'), slot('perde'), slot('parke', { surfaceTarget: 'FLOOR' }), slot('boya', { surfaceTarget: 'WALL' })]);
    expect(cats(dropOutOfScopeSlots(b, scope).brief)).toEqual(['hali', 'boya']);
    const named = brief([slot('hali'), slot('perde', { named: true })]);
    expect(dropOutOfScopeSlots(named, scope).dropped).toBe(0);
  });
  it('keeps the brief when every slot would go', () => {
    const b = brief([slot('perde')]);
    expect(dropOutOfScopeSlots(b, scope).brief).toBe(b);
  });
});

describe('typed `excluded` field is flag-on only', () => {
  const ok = {
    onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: [] }, lighting: 'DAYLIGHT', baseboard: true,
    budgetShare: { floor: 1, wall: 1, ceiling: 1, openings: 1, lighting: 1, furniture: 1, appliance: 1, textile: 1 }, summary: 's', unmet: [],
    slots: [slot('kanepe')],
  };
  const excluded = { categories: ['perde'], surfaces: ['FLOOR'], scope: 'specific' };
  it('the flag-on schema accepts it (and its absence); the flag-off schema stays strict and byte-identical', () => {
    expect(briefStage([], true).zod.safeParse({ ...ok, excluded }).success).toBe(true);
    expect(briefStage([], true).zod.safeParse(ok).success).toBe(true);
    expect(briefStage([], true).zod.safeParse({ ...ok, excluded: { ...excluded, scope: 'x' } }).success).toBe(false);
    expect(briefStage([], true).zod.safeParse({ ...ok, bogus: 1 }).success).toBe(false);
    expect(briefStage([]).zod.safeParse({ ...ok, excluded }).success).toBe(false);
    expect(JSON.stringify(briefStage([]).provider.schema)).not.toContain('excluded');
    expect(JSON.stringify(briefStage([], true).provider.schema)).toContain('"excluded"');
  });
  it('the flag-on prompt carries the scope rule; the flag-off prefix does not', () => {
    expect(briefPrefix({ complete: true })).toContain('excluded.scope');
    expect(briefPrefix()).not.toContain('excluded');
  });
});
