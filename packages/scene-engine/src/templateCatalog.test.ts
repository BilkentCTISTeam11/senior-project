import { describe, expect, it } from 'vitest';
import { type KitchenRun, type PlacedItem, type RoomDocument, type SceneDocument, emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { summarizeCost, type PricedProduct } from './cost';
import { customFurnitureBaselineOf, templateIssues } from './customFurniture';
import {
  configReasonsOf,
  configuredItemProblem,
  templateCatalogOf,
  templateRevisionPairs,
  type ProductConfigTemplateRef,
  type TemplateCatalogSource,
} from './templateCatalog';
import { validateScene, type ProductDims } from './validation';
import { CARCASS_DEFAULTS } from './carcass/constants';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const payload = (extra: Record<string, unknown> = {}) => ({
  params: { width: { min: 0.3, max: 1.2, step: 0.05 }, height: { min: 0.72, max: 0.72 }, depth: { min: 0.35, max: 0.6, step: 0.01 } },
  // CV3-02a: two doors by default and a HOB slot (a plain base carcass), so every width in range is buildable.
  options: { doors: { values: [1, 2], default: 2 } },
  finishKinds: ['frontFinish'],
  slots: [{ key: 'oven', kind: 'HOB', acceptsCategoryIds: ['cat-oven'] }],
  ...extra,
});
const lineOptions = {
  frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }, { id: 'walnut', labelTr: 'Ceviz', labelEn: 'Walnut', hidden: true }],
};
const ref = (extra: Partial<ProductConfigTemplateRef> = {}): ProductConfigTemplateRef => ({
  lineId: 'line', lineStatus: 'ACTIVE', moduleType: 'BASE', currentRev: 2, ...extra,
});
const source = (extra: Partial<TemplateCatalogSource> = {}): TemplateCatalogSource => ({
  products: [{ id: 'module', available: true, configTemplate: ref() }, { id: 'oven', available: true, configTemplate: null }],
  revisions: [
    { productId: 'module', rev: 1, payloadVersion: 1, payload: payload({ slots: [] }) },
    { productId: 'module', rev: 2, payloadVersion: 1, payload: payload() },
  ],
  lines: [{ id: 'line', options: lineOptions, carcassDefaults: CARCASS_DEFAULTS }],
  ...extra,
});
const config = (extra: Partial<NonNullable<PlacedItem['config']>> = {}) => ({ templateRev: 2, width: 0.6, height: 0.72, depth: 0.56, options: {}, ...extra });
const item = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'module', variantId: null, assetVersion: 1, position: { x, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const run: KitchenRun = { id: 'r1', kind: 'BASE', wall: { wallId: 'w0' }, fixedEnd: 'START', inset: 0 };
const scene = (items: PlacedItem[], kitchenRuns: KitchenRun[] = [run]): SceneDocument => ({ ...emptyScene('room'), items, kitchenRuns });
const dims = new Map<string, ProductDims>([
  ['module', { productId: 'module', width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR' }],
  ['oven', { productId: 'oven', width: 0.6, depth: 0.55, height: 0.6, anchorType: 'FLOOR', categoryId: 'cat-oven' }],
  ['fridge', { productId: 'fridge', width: 0.6, depth: 0.55, height: 0.6, anchorType: 'FLOOR', categoryId: 'cat-fridge' }],
  ['sofa', { productId: 'sofa', width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR', categoryId: 'cat-sofa' }],
]);
const codes = (s: SceneDocument, catalog = templateCatalogOf(source()), stored?: SceneDocument) =>
  templateIssues(s, catalog, dims, stored && customFurnitureBaselineOf(stored, catalog)).map(
    (i) => `${i.code}:${i.severity}:${i.itemIds.join('+')}:${i.details?.reason ?? i.details?.currentRev ?? i.details?.reasons ?? ''}`,
  );

describe('CV3-01b templateCatalogOf (§6.1)', () => {
  it('builds entries for template products only, with revisions read by payload version and the line options', () => {
    const catalog = templateCatalogOf(source({
      revisions: [...source().revisions, { productId: 'module', rev: 3, payloadVersion: 9, payload: payload() }, { productId: 'module', rev: 4, payloadVersion: 1, payload: { params: {} } }],
    }));
    expect([...catalog.keys()]).toEqual(['module']);
    const entry = catalog.get('module')!;
    expect(entry).toMatchObject({ lineId: 'line', lineStatus: 'ACTIVE', moduleType: 'BASE', currentRev: 2, available: true });
    // An unknown payload version and an unparsable payload are left out, never guessed.
    expect([...entry.revisions.keys()].sort()).toEqual([1, 2]);
    expect(entry.lineOptions.frontFinish.map((o) => o.id)).toEqual(['oak', 'walnut']);
    expect(entry.lineOptions.worktop).toEqual([]);
  });

  it('never uses a DRAFT line revision; an unparsable line catalogue offers no finish', () => {
    const catalog = templateCatalogOf(source({
      products: [{ id: 'module', available: true, configTemplate: ref({ lineStatus: 'DRAFT' }) }],
      lines: [{ id: 'line', options: { frontFinish: 'nope' } }],
    }));
    expect(catalog.get('module')!.revisions.size).toBe(0);
    expect(catalog.get('module')!.lineOptions).toEqual({ frontFinish: [], handle: [], carcass: [], worktop: [] });
  });

  it('a DRAFT line offers no options either, so the API (which reads them) and the editor (which does not) agree (review C6)', () => {
    const draft = { id: 'module', available: true, configTemplate: ref({ lineStatus: 'DRAFT' }) };
    const withOptions = templateCatalogOf(source({ products: [draft] }));
    const withoutOptions = templateCatalogOf(source({ products: [draft], lines: [], revisions: [] }));
    expect(withOptions).toEqual(withoutOptions);
  });

  it('templateRevisionPairs: pinned and current revisions of template items, once each', () => {
    const templates = new Map([['module', { currentRev: 2 }]]);
    expect(templateRevisionPairs([item('a', 1, { config: config({ templateRev: 1 }) }), item('b', 2, { config: config() }), item('c', 3, { productId: 'sofa' })], templates))
      .toEqual([{ productId: 'module', rev: 2 }, { productId: 'module', rev: 1 }]);
    // Review S1: a revision outside 1..999 999 999 is never asked for.
    expect(templateRevisionPairs([item('a', 1, { config: config({ templateRev: 2_147_483_648 }) })], templates)).toEqual([{ productId: 'module', rev: 2 }]);
  });
});

describe('CV3-01b configuredItemProblem (§6.3)', () => {
  const catalog = templateCatalogOf(source());
  it.each([
    ['ok', item('a', 1, { config: config({ frontFinish: 'oak' }) }), catalog, null],
    ['not a template', item('a', 1, { productId: 'sofa', config: config() }), catalog, 'CONFIG_TEMPLATE_UNKNOWN'],
    ['hidden line', item('a', 1, { config: config() }), templateCatalogOf(source({ products: [{ id: 'module', available: true, configTemplate: ref({ lineStatus: 'HIDDEN' }) }] })), 'CONFIG_LINE_UNAVAILABLE'],
    ['draft line', item('a', 1, { config: config() }), templateCatalogOf(source({ products: [{ id: 'module', available: true, configTemplate: ref({ lineStatus: 'DRAFT' }) }] })), 'CONFIG_LINE_UNAVAILABLE'],
    ['inactive product', item('a', 1, { config: config() }), templateCatalogOf(source({ products: [{ id: 'module', available: false, configTemplate: ref() }] })), 'CONFIG_LINE_UNAVAILABLE'],
    ['stale revision', item('a', 1, { config: config({ templateRev: 1 }) }), catalog, 'CONFIG_REVISION_STALE'],
    ['off range', item('a', 1, { config: config({ width: 1.5 }) }), catalog, 'CONFIG_INVALID'],
    ['hidden finish', item('a', 1, { config: config({ frontFinish: 'walnut' }) }), catalog, 'CONFIG_INVALID'],
    ['current revision missing', item('a', 1, { config: config() }), templateCatalogOf(source({ revisions: [] })), 'CONFIG_TEMPLATE_UNKNOWN'],
  ] as const)('%s', (_label, placed, templates, code) => {
    expect(configuredItemProblem({ productId: placed.productId, config: placed.config! }, templates)?.code ?? null).toBe(code);
  });

  it('the CONFIG_INVALID issue carries its reasons, read back by configReasonsOf (review C5/S9)', () => {
    const [issue] = templateIssues(scene([item('h', 1, { config: config({ width: 1.5, frontFinish: 'walnut', options: { doors: 3 } }), runId: 'r1' })]), catalog, dims);
    expect(configReasonsOf(issue!)).toEqual([
      { field: 'width', reason: 'out-of-range' },
      { field: 'options.doors', reason: 'option-value' },
      { field: 'frontFinish', reason: 'unknown-finish' },
    ]);
    expect(configReasonsOf({})).toEqual([]);
  });

  it('CV3-02a: a config in range that its carcass cannot build is CONFIG_INVALID `infeasible`, judged with the line carcass', () => {
    // One door 0.90 m wide: inside the ranges, outside the 0.25–0.60 m leaf rule.
    expect(configuredItemProblem({ productId: 'module', config: config({ width: 0.9, options: { doors: 1 } }) }, catalog)).toEqual({
      code: 'CONFIG_INVALID', reasons: [{ field: 'carcass.door-width', reason: 'infeasible' }],
    });
    expect(configuredItemProblem({ productId: 'module', config: config({ width: 0.9, options: { doors: 2 } }) }, catalog)).toBeNull();
    // The catalogue carries all six carcass keys: stored ones win, gaps (and an older API without the field) take the defaults.
    const partial = templateCatalogOf(source({ lines: [{ id: 'line', options: lineOptions, carcassDefaults: { plinthH: 0.15 } }] }));
    expect(partial.get('module')!.lineCarcass).toEqual({ panelT: 0.018, backT: 0.008, plinthH: 0.15, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 });
    expect(catalog.get('module')).toMatchObject({ lineCarcass: CARCASS_DEFAULTS, lineCarcassKnown: true });
    // Review 13: a line whose carcass the reads did not return (failed read, older API) is not judged by the defaults.
    const unknown = templateCatalogOf(source({ lines: [{ id: 'line', options: lineOptions }] }));
    expect(unknown.get('module')!.lineCarcassKnown).toBe(false);
    expect(configuredItemProblem({ productId: 'module', config: config({ width: 0.9, options: { doors: 1 } }) }, unknown)).toBeNull();
    expect(templateCatalogOf(source({ lines: [] })).get('module')!.lineCarcassKnown).toBe(false);
    // A plinth so high that the 0.72 m envelope leaves no carcass: the same config is infeasible on that line.
    const high = templateCatalogOf(source({ lines: [{ id: 'line', options: lineOptions, carcassDefaults: { plinthH: 0.5, worktopT: 0.2 } }] }));
    expect(configuredItemProblem({ productId: 'module', config: config() }, high)?.code).toBe('CONFIG_INVALID');
  });

  it('a stale revision names the current one; an invalid config lists every rejection', () => {
    expect(configuredItemProblem({ productId: 'module', config: config({ templateRev: 1 }) }, catalog)).toEqual({ code: 'CONFIG_REVISION_STALE', currentRev: 2 });
    expect(configuredItemProblem({ productId: 'module', config: config({ width: 1.5, frontFinish: 'walnut' }) }, catalog)).toEqual({
      code: 'CONFIG_INVALID', reasons: [{ field: 'width', reason: 'out-of-range' }, { field: 'frontFinish', reason: 'unknown-finish' }],
    });
  });
});

describe('CV3-01b templateIssues (§6.3, §6.4) and the unchanged downgrade', () => {
  const host = (extra: Partial<PlacedItem> = {}) => item('h', 1, { config: config(), runId: 'r1', runOffset: 0.5, ...extra });
  const guest = (extra: Partial<PlacedItem> = {}) => item('g', 1, { productId: 'oven', slot: { hostItemId: 'h', key: 'oven' }, ...extra });

  it('a consistent kitchen has no issue', () => {
    expect(codes(scene([host(), guest()]))).toEqual([]);
  });

  it('new or changed items BLOCK with the specific code', () => {
    expect(codes(scene([host({ config: config({ templateRev: 1 }) })]))).toEqual(['CONFIG_REVISION_STALE:BLOCK:h:2']);
    expect(codes(scene([host({ config: config({ width: 1.5 }) })]))).toEqual(['CONFIG_INVALID:BLOCK:h:width:out-of-range']);
    expect(codes(scene([host({ productId: 'sofa' })]))).toEqual(['CONFIG_TEMPLATE_UNKNOWN:BLOCK:h:', 'RUN_MODULE_NOT_TEMPLATE:BLOCK:h:']);
    expect(codes(scene([item('t', 1)]))).toEqual(['CONFIG_REQUIRED:BLOCK:t:']);
    expect(codes(scene([host(), guest({ slot: { hostItemId: 'h', key: 'dishwasher' } })]))).toEqual(['SLOT_KEY_UNKNOWN:BLOCK:g+h:']);
    expect(codes(scene([host(), guest({ productId: 'fridge' })]))).toEqual(['SLOT_GUEST_NOT_ACCEPTED:BLOCK:g+h:']);
    // Guest category unknown (no dims): not accepted, fail closed.
    expect(codes(scene([host(), guest({ productId: 'gone' })]))).toEqual(['SLOT_GUEST_NOT_ACCEPTED:BLOCK:g+h:']);
  });

  it('the slot key is checked against the host pinned revision: rev 1 declares no slot', () => {
    const stored = scene([host({ config: config({ templateRev: 1 }) })]);
    // The host is unchanged (retired revision, a WARNING); the new guest in it is refused.
    expect(codes(scene([host({ config: config({ templateRev: 1 }) }), guest()]), undefined, stored)).toEqual([
      'CONFIG_REVISION_RETIRED:WARNING:h:CONFIG_REVISION_STALE',
      'SLOT_KEY_UNKNOWN:BLOCK:g+h:',
    ]);
  });

  it('unchanged items only warn (C1): a retired revision, a now-hidden option, line or product, a broken slot', () => {
    const hiddenOption = scene([host({ config: config({ frontFinish: 'walnut' }) })]);
    expect(codes(hiddenOption, undefined, hiddenOption)).toEqual(['CONFIG_REVISION_RETIRED:WARNING:h:CONFIG_INVALID']);
    const hiddenLine = templateCatalogOf(source({ products: [{ id: 'module', available: true, configTemplate: ref({ lineStatus: 'HIDDEN' }) }] }));
    const kitchen = scene([host(), guest()]);
    expect(codes(kitchen, hiddenLine, kitchen)).toEqual(['CONFIG_REVISION_RETIRED:WARNING:h:CONFIG_LINE_UNAVAILABLE']);
    const notTemplate = scene([host({ productId: 'sofa' }), guest({ productId: 'fridge' })]);
    expect(codes(notTemplate, undefined, notTemplate)).toEqual([
      'CONFIG_REVISION_RETIRED:WARNING:h:CONFIG_TEMPLATE_UNKNOWN',
      'RUN_MODULE_NOT_TEMPLATE:WARNING:h:',
      'SLOT_KEY_UNKNOWN:WARNING:g+h:',
    ]);
    const wrongGuest = scene([host(), guest({ productId: 'fridge' })]);
    expect(codes(wrongGuest, undefined, wrongGuest)).toEqual(['SLOT_GUEST_NOT_ACCEPTED:WARNING:g+h:']);
    // A moved item is unchanged; an unchanged plain template item is left alone.
    const plain = scene([item('t', 1)]);
    expect(codes(scene([{ ...item('t', 2) }]), undefined, plain)).toEqual([]);
  });

  it('a changed config, product swap or a changed host makes the issue a BLOCK again', () => {
    const stored = scene([host({ config: config({ frontFinish: 'walnut' }) })]);
    expect(codes(scene([host({ config: config({ frontFinish: 'walnut', width: 0.9 }) })]), undefined, stored)).toEqual([
      'CONFIG_INVALID:BLOCK:h:frontFinish:unknown-finish',
    ]);
    const wrongGuest = scene([host(), guest({ productId: 'fridge' })]);
    expect(codes(scene([host({ config: config({ width: 0.9 }) }), guest({ productId: 'fridge' })]), undefined, wrongGuest)).toEqual([
      'SLOT_GUEST_NOT_ACCEPTED:BLOCK:g+h:',
    ]);
    // Each stored identity covers one item: a copy of an unchanged broken item is new.
    expect(codes(scene([host({ productId: 'sofa', runId: undefined }), { ...host({ productId: 'sofa', runId: undefined }), position: { x: 2, y: 0, z: 3 } }]), undefined, scene([host({ productId: 'sofa', runId: undefined })])))
      .toEqual(['CONFIG_REVISION_RETIRED:WARNING:h:CONFIG_TEMPLATE_UNKNOWN', 'CONFIG_TEMPLATE_UNKNOWN:BLOCK:h:']);
  });

  it('validateScene runs the template rules with the baseline catalogue, or an explicit one; without either they are skipped', () => {
    const catalog = templateCatalogOf(source());
    const broken = scene([host({ config: config({ width: 1.5 }) })]);
    const of = (options: Parameters<typeof validateScene>[3]) =>
      validateScene(room, broken, dims, { skipWalkway: true, ...options }).issues.filter((i) => i.code.startsWith('CONFIG_')).map((i) => `${i.code}:${i.severity}`);
    expect(of({})).toEqual([]);
    expect(of({ templates: catalog })).toEqual(['CONFIG_INVALID:BLOCK']);
    expect(of({ previousCustomFurniture: customFurnitureBaselineOf(scene([]), catalog) })).toEqual(['CONFIG_INVALID:BLOCK']);
    expect(of({ previousCustomFurniture: customFurnitureBaselineOf(broken, catalog) })).toEqual(['CONFIG_REVISION_RETIRED:WARNING']);
    expect(validateScene(room, broken, dims, { skipWalkway: true, previousCustomFurniture: customFurnitureBaselineOf(broken, catalog) }).ok).toBe(true);
  });
});

describe('CV3-01b summarizeCost configuredLines (§7)', () => {
  const priced = new Map<string, PricedProduct>([
    ['module', {
      productId: 'module', name: 'Alt modül', price: 0, currency: 'TRY', configTemplate: { lineId: 'line' },
      vendor: { id: 'platform', slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri' }, variants: [],
    }],
    ['sofa', { productId: 'sofa', name: 'Kanepe', price: 100, currency: 'TRY', vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [] }],
  ]);
  const catalog = templateCatalogOf(source());

  it('lists configured modules from the snapshot with no price or vendor; totals and vendors are unchanged', () => {
    const s = scene([item('a', 1, { config: config({ width: 0.9 }), runId: 'r1' }), item('b', 2, { config: config() }), item('s', 3, { productId: 'sofa' })]);
    const cost = summarizeCost(s, priced, undefined, catalog);
    expect(cost.configuredLines).toEqual([
      { itemId: 'a', productId: 'module', name: 'Alt modül', lineId: 'line', moduleType: 'BASE', width: 0.9, height: 0.72, depth: 0.56, templateRev: 2, runId: 'r1' },
      { itemId: 'b', productId: 'module', name: 'Alt modül', lineId: 'line', moduleType: 'BASE', width: 0.6, height: 0.72, depth: 0.56, templateRev: 2 },
    ]);
    expect(cost.lines.map((l) => l.itemId)).toEqual(['s']);
    expect(cost.vendors.map((v) => v.vendorId)).toEqual(['v']);
    expect(cost).toMatchObject({ total: 100, itemCount: 1, unpriced: [] });
    expect(JSON.stringify(cost.configuredLines)).not.toMatch(/price|vendor|platform/i);
  });

  it('a configured item outside the snapshot (a filtered share) or not a template is unpriced, never listed', () => {
    const s = scene([item('a', 1, { config: config() }), item('x', 2, { productId: 'sofa', config: config() })]);
    const shared = summarizeCost(s, new Map([['sofa', priced.get('sofa')!]]), undefined, catalog);
    expect(shared.configuredLines).toEqual([]);
    expect(shared.unpriced).toEqual(['a', 'x']);
    // A template product without a config is unpriced by the catalogue too, even without the snapshot marker.
    const unmarked = new Map([['module', { ...priced.get('module')!, configTemplate: undefined }]]);
    expect(summarizeCost(scene([item('t', 1)]), unmarked, undefined, catalog)).toMatchObject({ lines: [], vendors: [], unpriced: ['t'] });
  });
});
