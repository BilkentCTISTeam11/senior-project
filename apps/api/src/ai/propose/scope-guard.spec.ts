import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder } from './__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from './pipeline';
import { backfillCore, backfillGateReason, dropOutOfScopeSlots, effectiveSurfaceTarget, type BackfillInput } from './room-core';
import { mergeScope, parseUserScope, SCOPE_CATEGORY_PHRASES } from './scope-guard';
import { DEFAULT_OPTIONS } from './stage-runner';
import { briefPrefix, briefStage, type Brief } from './stages/brief';
import { CATEGORY_SLUGS } from './vocabulary';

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

describe('SCOPE_CATEGORY_PHRASES dictionary integrity', () => {
  it('uses only valid leaf slugs from CATEGORY_SLUGS', () => {
    const valid = new Set<string>(CATEGORY_SLUGS);
    for (const entry of SCOPE_CATEGORY_PHRASES) {
      for (const slug of entry.slugs) expect(valid.has(slug), `${entry.words.join(' ')} -> ${slug}`).toBe(true);
    }
  });
});

describe('parseUserScope: table-driven matrix (findings 1, 3, 4, 5, 6, 7, 8)', () => {
  it.each<[string, string[], string[], boolean]>([
    // Core TR/EN exclusions & keeps
    ['TV ünitesi ve perde ekleme, duvara ve zemine dokunma.', ['perde', 'tv-unitesi'], ['FLOOR', 'WALL'], false],
    ['Zemini koru.', [], ['FLOOR'], false],
    ['Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.', [], ['FLOOR'], false],
    ['perde istemiyorum', ['perde'], [], false],
    ['Halı ekle ve TV ünitesi ekleme', ['tv-unitesi'], [], false],
    ['Perde ekle, tv ünitesi ekleme', ['tv-unitesi'], [], false],
    ['Duvarlar olduğu gibi kalsın', [], ['WALL'], false],
    ["Don't add a TV unit or a curtain.", ['perde', 'tv-unitesi'], [], false],
    ['Do not touch the walls, keep the floor.', [], ['FLOOR', 'WALL'], false],
    ['No curtains please', ['perde'], [], false],
    ['Leave the floor as is', [], ['FLOOR'], false],

    // Finding #1: Turkish privative double negation vs positive privative
    ['perdesiz olmasın', [], [], false],
    ['halısız olmasın', [], [], false],
    ['PERDESİZ OLMASIN', [], [], false],
    ['perdesiz kalmasın', [], [], false],
    ['perdesiz değil', [], [], false],
    ['TV ünitesiz olmasın', [], [], false],
    ['perdesiz olmasın, halı istemiyorum', ['hali'], [], false],
    ['perdesiz olsun', ['perde'], [], false],
    ['halısız bir salon istiyorum', ['hali'], [], false],

    // Finding #3: whole-room requests never wrongly gated as narrow
    ['Japandi tarzında bir salon tasarla', [], [], false],
    ['sadece japandi olsun', [], [], false],
    ['her şeyi yenile', [], [], false],
    ['Sadece Japandi olsun. Zemini koru.', [], ['FLOOR'], false],
    ['Sadece 80 bin. Halı da olsun.', [], [], false],
    ['Japandi tarzında bir salon tasarla, sadece perde ekleme.', ['perde'], [], false],
    ['Modern salon tasarla, sadece zemini koru.', [], ['FLOOR'], false],
    ['Design a living room, just keep the floor.', [], ['FLOOR'], false],
    ['Sadece halı değil, salonu tasarla', [], [], false],
    ['Not just a rug, redesign the room', [], [], false],
    ['Sadece serin tonlar olsun', [], [], false],
    ['Sadece perde ekleme', ['perde'], [], false],
    ['Sadece zemini koru', [], ['FLOOR'], false],
    ['Salonu baştan tasarla', [], [], false],
    ['Japandi olsun, 90 bin TL yi geçme', [], [], false],
    ['Sadece sehpa değil, komple salonu tasarla', [], [], false],
    ['Not just a rug, the whole room', [], [], false],

    // Genuine narrow requests stay narrow = true
    ['Mevcut eşyalarımı taşıma, sadece bir halı öner.', [], [], true],
    ['only a rug please', [], [], true],
    ['Just a coffee table', [], [], true],
    ['Yalnızca perde ekle', [], [], true],
    ['sadece duvarları boya', [], [], true],
    ['Sadece duvarı boya, zemini koru', [], ['FLOOR'], true],
    ['Bir halı yeter', [], [], true],
    ['Sadece yemek masasını yenile', [], [], true],

    // Finding #4: Turkish verbal nouns vs genuine negative imperatives
    ['Ahşap zemin kaplama olsun', [], [], false],
    ['Duvar kaplama yap', [], [], false],
    ['Duvar boyama istiyorum', [], [], false],
    ['Perde ekleme yapalım', [], [], false],
    ['Zemin yenileme yapalım', [], [], false],
    ['Duvar boyama için öneri', [], [], false],
    ['TV ünitesi eklemeyi unutma', [], [], false],
    ['Duvara kaplama yapma', [], ['WALL'], false],
    ['Zemini kaplamayın', [], ['FLOOR'], false],
    ['Duvarları boyama', [], ['WALL'], false],

    // Finding #5: attribute-qualified negations do not ban categories or lock surfaces
    ['Duvarlar koyu olmasın', [], [], false],
    ['Zemin çok koyu olmasın', [], [], false],
    ['Kanepe siyah olmasın', [], [], false],
    ['Halı küçük olmasın', [], [], false],
    ['Siyah sehpa istemiyorum', [], [], false],
    ['Kırmızı halı istemiyorum', [], [], false],
    ['No dark curtains', [], [], false],
    ["Don't add a red rug", [], [], false],
    ['Deri kanepe olmasın', [], [], false],
    ['Eski tarz koltuk istemiyorum', [], [], false],
    ["Don't paint the walls dark", [], [], false],
    // Unqualified negations & adjective-described keeps still act
    ['Perde olmasın', ['perde'], [], false],
    ['Hiç perde olmasın', ['perde'], [], false],
    ['Halı da olmasın', ['hali'], [], false],
    ['Koyu zemini koru', [], ['FLOOR'], false],
    ['Kırmızı halı istemiyorum, perde ekleme', ['perde'], [], false],

    // Finding #6: clause stops & comma boundaries (TR & EN)
    ['Duvarı boya, zemini değiştirme', [], ['FLOOR'], false],
    ['Duvarı boya, perde ekleme', ['perde'], [], false],
    ['zemini değiştirme ama duvarı boya', [], ['FLOOR'], false],
    ['Duvarı boyayalım, zemine dokunma', [], ['FLOOR'], false],
    ['Halı seç, perde ekleme', ['perde'], [], false],
    ["Don't touch the floor, paint the walls", [], ['FLOOR'], false],
    ["Don't add a TV unit, add a rug", ['tv-unitesi'], [], false],
    ['Keep the floor, repaint walls', [], ['FLOOR'], false],
    ["Don't touch the floor and paint the walls", [], ['FLOOR'], false],
    ['Keep the floor and repaint walls', [], ['FLOOR'], false],
    // Comma-separated lists under a single negation stay merged
    ['Perde, halı ve TV ünitesi ekleme', ['hali', 'perde', 'tv-unitesi'], [], false],
    ['Duvara, zemine dokunma', [], ['FLOOR', 'WALL'], false],
    ["Don't add a TV unit, rug, or curtains", ['hali', 'perde', 'tv-unitesi'], [], false],

    // Finding #7: explicit dictionary (no stem false positives; compound slugs & disambiguation)
    ['Kötü kombin olmasın', [], [], false],
    ['Sadece bu halinde kalsın', [], [], false],
    ['Yatay çizgili istemiyorum', [], [], false],
    ['Bundan dolayı ekleme', [], [], false],
    ['no dining table', ['yemek-masasi'], [], false],
    ['no storage', [], [], false],
    ['avize ekleme', ['avize-sarkit'], [], false],
    ['konsol ekleme', ['konsol-dresuar'], [], false],
    ['ayakkabılık ekleme', ['ayakkabilik-portmanto'], [], false],
    ['masa ekleme', ['yemek-masasi'], [], false],
    ['raf ekleme', ['duvar-rafi'], [], false],
    ['yan sehpa ekleme', ['yan-sehpa'], [], false],
    ['TV ünitesi ekleme', ['tv-unitesi'], [], false],
    ['televizyon ekleme', ['televizyon'], [], false],
    ['HALI İSTEMİYORUM', ['hali'], [], false],
    ['ZEMİNİ KORU', [], ['FLOOR'], false],

    // Finding #8: wall/ceiling compound items & parquet material vs kept floor
    ['Duvar rafı ekleme', ['duvar-rafi'], [], false],
    ['Duvar saati istemiyorum', ['duvar-saati'], [], false],
    ['Duvar apliği ekleme', ['duvar-aplik'], [], false],
    ['Duvar kağıdı istemiyorum', ['duvar-kagidi'], [], false],
    ['Duvar boyası istemiyorum, duvar kağıdı olsun', ['boya'], [], false],
    ['Tavan vantilatörü istemiyorum', ['tavan-vantilatoru'], [], false],
    ['Parke istemiyorum, fayans olsun', ['parke'], [], false],
    ['Parkeyi koru', [], ['FLOOR'], false],
    ['Parkeye dokunma', [], ['FLOOR'], false],
    ['Keep the parquet', [], ['FLOOR'], false],
  ])('%s -> cats=%j surfaces=%j narrow=%s', (text, categories, surfaces, narrow) => {
    const s = parseUserScope(text);
    expect(sorted(s.excludedCategories)).toEqual(categories);
    expect(sorted(s.keptSurfaces)).toEqual(surfaces);
    expect(s.narrow).toBe(narrow);
  });

  it('does not act on positive or unrelated text (conservative)', () => {
    for (const text of [
      'Salonumu modern ve ferah yap', 'TV ünitesi ve perde ekle', 'Zemini değiştir, duvarları boya',
      'Add a rug and repaint the walls', 'Perde olsun', '', 'Make it nicer, keep it cozy',
    ]) {
      const s = parseUserScope(text);
      expect([text, sorted(s.excludedCategories), sorted(s.keptSurfaces), s.narrow]).toEqual([text, [], [], false]);
    }
  });
});

describe('parseUserScope: single requested item (narrow) & wholeRoom cue matrix (TR & EN)', () => {
  it.each<[string, boolean, boolean, string[], string[]]>([
    // Single requested item with no whole-room cue -> narrow = true (EN & TR)
    ['Suggest a rug without moving existing furniture.', true, false, [], []],
    ['Without moving existing furniture, suggest a rug.', true, false, [], []],
    ['Suggest a rug without moving my sofa.', true, false, [], []],
    ['Suggest a rug without touching the walls.', true, false, [], ['WALL']],
    ['Suggest a rug.', true, false, [], []],
    ['Recommend a coffee table.', true, false, [], []],
    ['Propose a floor lamp.', true, false, [], []],
    ['Add a rug.', true, false, [], []],
    ['Pick a chandelier.', true, false, [], []],
    ['Can you suggest a rug for my living room?', true, false, [], []],
    ['Put a rug under the sofa.', true, false, [], []],
    ['I need a bookshelf.', true, false, [], []],
    ["I'd like a lamp.", true, false, [], []],
    ['Rug suggestion please.', true, false, [], []],
    ['Keep the floor and suggest a rug.', true, false, [], ['FLOOR']],
    ['Do not move existing furniture, suggest a rug.', true, false, [], []],
    ['Mevcut eşyalarımı taşıma, bir halı öner.', true, false, [], []],
    ['Bir halı öner, mevcut eşyalarımı taşıma.', true, false, [], []],
    ['Mevcut eşyalarımı taşıma ve bir halı öner.', true, false, [], []],
    ['Eşyalara dokunmadan bir halı öner.', true, false, [], []],
    ['Kanepeye dokunmadan bir halı öner.', true, false, [], []],
    ['Kanepenin altına bir halı öner.', true, false, [], []],
    ['Koltuğun yanına bir lambader ekle.', true, false, [], []],
    ['Bir halı öner.', true, false, [], []],
    ['Bir sehpa önerir misin?', true, false, [], []],
    ['Salonum için bir halı öner.', true, false, [], []],
    ['Bir kitaplık ekle.', true, false, [], []],
    ['Bir lamba öner.', true, false, [], []],
    ['Halı önerisi', true, false, [], []],
    ['Zemini koru, bir halı öner.', true, false, [], ['FLOOR']],
    ["Don't redesign the room, just suggest a rug.", true, false, [], []],
    ['Odayı yenileme, bir halı öner.', true, false, [], []],

    // Multiple requested items, surface+item, negated requests, or whole-room cues -> narrow = false
    ['Suggest a rug and a coffee table.', false, false, [], []],
    ['Add a rug and curtains without moving existing furniture.', false, false, [], []],
    ['Bir halı ve bir sehpa öner.', false, false, [], []],
    ['Bir halı ekle, bir de sehpa ekle.', false, false, [], []],
    ['Add a rug and repaint the walls.', false, false, [], []],
    ['Duvarı boya, bir halı öner.', false, false, [], []],
    ["I don't want to add a red rug.", false, false, [], []],
    ['Do not add a red rug.', false, false, [], []],
    ['TV ünitesi ve perde ekleme, duvara ve zemine dokunma.', false, false, ['perde', 'tv-unitesi'], ['FLOOR', 'WALL']],
    ['Do not add a TV stand or curtains. Leave walls and floor untouched.', false, false, ['perde', 'tv-unitesi'], ['FLOOR', 'WALL']],

    // Explicit whole-room (re)design cues -> wholeRoom = true, narrow = false
    ['Japandi tarzında bir salon tasarla', false, true, [], []],
    ['Salonu tasarla', false, true, [], []],
    ['Odayı baştan tasarla', false, true, [], []],
    ['Komple yenile', false, true, [], []],
    ['Sıfırdan bir salon tasarla', false, true, [], []],
    ['Salonu tasarla, bir halı da ekle', false, true, [], []],
    ['Design the room', false, true, [], []],
    ['Design a Japandi living room', false, true, [], []],
    ['Redesign the living room and suggest a rug', false, true, [], []],
    ['Design this room from scratch', false, true, [], []],
  ])('%s -> narrow=%s wholeRoom=%s cats=%j surfaces=%j', (text, narrow, wholeRoom, categories, surfaces) => {
    const s = parseUserScope(text);
    expect(s.narrow).toBe(narrow);
    expect(s.wholeRoom).toBe(wholeRoom);
    expect(sorted(s.excludedCategories)).toEqual(categories);
    expect(sorted(s.keptSurfaces)).toEqual(surfaces);
  });
});

describe('mergeScope', () => {
  it('unions the model reading with the text parse and never lifts a restriction', () => {
    const text = parseUserScope('Zemini koru.');
    const m = mergeScope(text, { categories: ['perde'], surfaces: ['WALL'], scope: 'specific' });
    expect(sorted(m.excludedCategories)).toEqual(['perde']);
    expect(sorted(m.keptSurfaces)).toEqual(['FLOOR', 'WALL']);
    expect(m.narrow).toBe(true);
    expect(m.wholeRoom).toBe(false);
    const lifted = mergeScope(parseUserScope('only a rug'), { categories: [], surfaces: [], scope: 'whole_room' });
    expect(lifted.narrow).toBe(true);
    expect(lifted.wholeRoom).toBe(false);
    // Model defaulting scope to 'whole_room' never lifts the furnished-room backfill gate either.
    const furnishedText = parseUserScope('TV ünitesi ekleme.');
    expect(mergeScope(furnishedText, { categories: [], surfaces: [], scope: 'whole_room' }).wholeRoom).toBe(false);
    expect(mergeScope(text, undefined)).toBe(text);
  });
});

describe('backfillGateReason (furnished-room backfill gate)', () => {
  it('allows backfill on empty/near-empty rooms or explicit whole-room cues, and blocks on narrow or furnished rooms without a cue', () => {
    expect(backfillGateReason({ narrow: false, wholeRoom: false }, 0)).toBeNull();
    expect(backfillGateReason({ narrow: false, wholeRoom: false }, 1)).toBeNull();
    expect(backfillGateReason({ narrow: false, wholeRoom: false }, 2)).toBe('furnished');
    expect(backfillGateReason({ narrow: false, wholeRoom: false }, 5)).toBe('furnished');
    expect(backfillGateReason({ narrow: false, wholeRoom: true }, 0)).toBeNull();
    expect(backfillGateReason({ narrow: false, wholeRoom: true }, 5)).toBeNull();
    expect(backfillGateReason({ narrow: true, wholeRoom: false }, 0)).toBe('narrow');
    expect(backfillGateReason({ narrow: true, wholeRoom: false }, 5)).toBe('narrow');
  });
});

describe('backfillCore honours the user scope', () => {
  const sparse = () => brief([slot('kanepe', { named: true })]);
  it('adds no excluded category and no finish slot for a kept surface', () => {
    const r = backfillCore(sparse(), input({ excludedCategories: new Set(['tv-unitesi', 'perde']), keptSurfaces: new Set(['WALL', 'FLOOR']) }));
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

describe('dropOutOfScopeSlots (Finding #2: model cannot lift exclusions or kept surfaces)', () => {
  const scope = { excludedCategories: new Set(['perde']), keptSurfaces: new Set(['FLOOR']) };

  it('drops excluded categories and kept surfaces even when the model marks named: true', () => {
    const b = brief([
      slot('hali'),
      slot('perde', { named: true }),
      slot('parke', { surfaceTarget: 'FLOOR', named: true }),
      slot('boya', { surfaceTarget: 'WALL' }),
    ]);
    const res = dropOutOfScopeSlots(b, scope);
    expect(res.dropped).toBe(2);
    expect(cats(res.brief)).toEqual(['hali', 'boya']);
  });

  it('resolves effective surfaceTarget matching planSlots so NONE or invalid targets cannot bypass keptSurfaces', () => {
    expect(effectiveSurfaceTarget(slot('parke', { surfaceTarget: 'NONE' }) as Brief['slots'][number])).toBe('FLOOR');
    expect(effectiveSurfaceTarget(slot('parke', { surfaceTarget: 'WALL' }) as Brief['slots'][number])).toBe('FLOOR');
    expect(effectiveSurfaceTarget(slot('boya', { surfaceTarget: 'NONE' }) as Brief['slots'][number])).toBe('WALL');
    expect(effectiveSurfaceTarget(slot('boya', { surfaceTarget: 'ACCENT_WALL' }) as Brief['slots'][number])).toBe('WALL');
    expect(effectiveSurfaceTarget(slot('boya', { surfaceTarget: 'CEILING' }) as Brief['slots'][number])).toBe('CEILING');
    expect(effectiveSurfaceTarget(slot('fayans', { surfaceTarget: 'FLOOR' }) as Brief['slots'][number])).toBe('FLOOR');
    expect(effectiveSurfaceTarget(slot('kanepe', { surfaceTarget: 'NONE' }) as Brief['slots'][number])).toBeUndefined();

    const floorBypass = brief([
      slot('hali'),
      slot('parke', { surfaceTarget: 'NONE' }),
      slot('parke', { surfaceTarget: 'WALL', named: true }),
      slot('fayans', { surfaceTarget: 'FLOOR' }),
      slot('fayans', { surfaceTarget: 'WALL' }),
    ]);
    const res = dropOutOfScopeSlots(floorBypass, scope);
    expect(res.dropped).toBe(3);
    expect(res.brief.slots.map((s) => `${s.category}:${s.surfaceTarget}`)).toEqual(['hali:NONE', 'fayans:WALL']);

    const wallScope = { excludedCategories: new Set<string>(), keptSurfaces: new Set(['WALL']) };
    const wallBypass = brief([
      slot('boya', { surfaceTarget: 'NONE', named: true }),
      slot('boya', { surfaceTarget: 'ACCENT_WALL', named: true }),
      slot('duvar-kagidi', { surfaceTarget: 'FLOOR' }),
      slot('boya', { surfaceTarget: 'CEILING' }),
    ]);
    const wallRes = dropOutOfScopeSlots(wallBypass, wallScope);
    expect(wallRes.dropped).toBe(3);
    expect(wallRes.brief.slots.map((s) => `${s.category}:${s.surfaceTarget}`)).toEqual(['boya:CEILING']);
  });

  it('drops all forbidden slots instead of returning them intact, allowing backfillCore to fill valid core slots', () => {
    const b = brief([slot('perde', { named: true }), slot('parke', { surfaceTarget: 'NONE' })]);
    const res = dropOutOfScopeSlots(b, scope);
    expect(res.dropped).toBe(2);
    expect(res.brief.slots).toEqual([]);
    const filled = backfillCore(res.brief, input({ excludedCategories: scope.excludedCategories, keptSurfaces: scope.keptSurfaces }));
    expect(cats(filled.brief)).toContain('kanepe');
    expect(cats(filled.brief)).not.toContain('perde');
    expect(cats(filled.brief)).not.toContain('parke');
  });
});

describe('pipeline finishedSurfaces respects free-colour (colorHex) finishes (Finding #10)', () => {
  const roomId = uuid(1);
  const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
  const pickFirst: Responder = (request) => {
    const data = JSON.parse((request.messages[0]!.content[1] as { text: string }).text.split('\n')[1]!) as { candidates: Record<string, { c: string }[]> };
    return { picks: Object.entries(data.candidates).map(([slotId, rows]) => ({ slotId, choice: rows[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
  };
  const relations: Responder = (request) => {
    const t = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[] };
    return { relations: t.items.map((i, n) => ({ item: i.alias, against: { wallIndex: n % 2 ? 1 : 2 } })) };
  };

  it('does not backfill parke or boya when floor/defaultWall carry colorHex', async () => {
    const w = new World();
    const usage = new FakeUsage();
    const ai = new FakeAi(usage, {
      brief: () => ({
        onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
        budgetShare: { floor: 0.1, wall: 0.1, ceiling: 0.02, openings: 0.08, lighting: 0.1, furniture: 0.5, appliance: 0, textile: 0.1 },
        slots: [slot('kanepe', { priority: 5, mustHave: true, named: true })], summary: 'Modern salon.', unmet: [],
      }),
      selection: pickFirst,
      relations,
      'layout-repair': () => ({ relations: [] }),
    });
    const pipeline = new ProposalPipeline({ ai, usage, candidates: w.candidates, products: w.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: w.catalog } as never,
      { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
    const working: SceneDocument = {
      ...emptyScene(roomId),
      floor: { key: 'floor/oak', colorHex: '#c8a97e' },
      defaultWall: { key: 'wall/paint-white', colorHex: '#f4f1ea' },
    };
    const out = await pipeline.run({
      roomId, userId: 'u1', designId: uuid(2), baseVersion: 1, operationId: 'prop-colorhex-01', lease, startedAt: Date.now(), mode: 'FULL_ROOM',
      brief: 'Modern bir salon tasarla', priceBand: null, allowMoveManual: false, pinned: [], room: w.room, working, stored: working, maxNewItems: 15, styles: ['modern'],
      roomCompleteness: true, catalogueCategories: [...new Set(w.products.map((p) => p.category))],
      finalChecks: async () => undefined,
    } as PipelineInput);
    expect(out.slots.some((s) => s.category === 'parke' || s.category === 'boya')).toBe(false);
    expect(out.scene.floor.colorHex).toBe('#c8a97e');
    expect(out.scene.defaultWall.colorHex).toBe('#f4f1ea');
  });

  const runComplete = async (briefText: string, working: SceneDocument, plannedSlots: ReturnType<typeof slot>[]) => {
    const w = new World();
    const usage = new FakeUsage();
    const ai = new FakeAi(usage, {
      brief: () => ({
        onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
        budgetShare: { floor: 0.1, wall: 0.1, ceiling: 0.02, openings: 0.08, lighting: 0.1, furniture: 0.5, appliance: 0, textile: 0.1 },
        slots: plannedSlots, summary: 'Japandi salon.', unmet: [],
      }),
      selection: pickFirst,
      relations,
      'layout-repair': () => ({ relations: [] }),
    });
    const pipeline = new ProposalPipeline({ ai, usage, candidates: w.candidates, products: w.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: w.catalog } as never,
      { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
    const out = await pipeline.run({
      roomId, userId: 'u1', designId: uuid(2), baseVersion: 1, operationId: 'prop-gate-01', lease, startedAt: Date.now(), mode: 'FULL_ROOM',
      brief: briefText, priceBand: null, allowMoveManual: false, pinned: [], room: w.room, working, stored: working, maxNewItems: 15, styles: ['modern'],
      roomCompleteness: true, catalogueCategories: [...new Set(w.products.map((p) => p.category))],
      finalChecks: async () => undefined,
    } as PipelineInput);
    const known = new Set(working.items.map((i) => i.id));
    const added = out.scene.items.filter((i) => !known.has(i.id)).map((i) => w.byId.get(i.productId)?.category).sort();
    return { w, out, added };
  };

  it('Japandi flow on an empty room still backfills all live LIVING core categories and finishes', async () => {
    const { out, added } = await runComplete('Japandi tarzında bir salon tasarla', emptyScene(roomId), [slot('kanepe', { priority: 5, mustHave: true, named: true })]);
    expect(added).toEqual(['avize-sarkit', 'hali', 'kanepe', 'lambader', 'perde', 'sehpa', 'tv-unitesi']);
    expect(out.slots.map((s) => `${s.layer}:${s.category}`)).toEqual(expect.arrayContaining(['WALL:boya', 'FLOOR:parke']));
  });

  it('furnished room skips core backfill without an explicit whole-room cue, and backfills when given one', async () => {
    const w = new World();
    const furnishedScene: SceneDocument = {
      ...emptyScene(roomId),
      floor: { key: 'floor/ceviz', productId: w.product('parke', 1).id },
      defaultWall: { key: 'wall/x', productId: w.product('boya', 0).id },
      items: [
        { id: 'ex-sofa', productId: w.product('kanepe').id, variantId: null, assetVersion: 2, position: { x: 0.6, y: 0, z: 2.6 }, rotationY: Math.PI / 2, anchor: 'FLOOR', origin: 'MANUAL' } as PlacedItem,
        { id: 'ex-table', productId: w.product('sehpa').id, variantId: null, assetVersion: 2, position: { x: 4.5, y: 0, z: 3.8 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' } as PlacedItem,
      ],
    };
    const withoutCue = await runComplete('TV ünitesi ekleme', furnishedScene, [slot('hali', { priority: 3 })]);
    expect(withoutCue.added).toEqual(['hali']);
    expect(withoutCue.added).not.toContain('avize-sarkit');

    const withCue = await runComplete('Odayı baştan tasarla, TV ünitesi ekleme', furnishedScene, [slot('hali', { priority: 3 })]);
    expect(withCue.added).toEqual(expect.arrayContaining(['avize-sarkit', 'hali', 'lambader', 'perde']));
    expect(withCue.added).not.toContain('tv-unitesi');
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
