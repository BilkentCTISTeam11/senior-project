import { evaluateLayoutQuality, footprintCorners, footprintOf, placedItemRotationY, polygonDistance, validateScene, type LayoutQualityReport, type ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { FakeAi, FakeUsage, uuid } from '../../src/ai/propose/__fixtures__/world';
import { segmentHitsConvex } from '../../src/ai/propose/living-guard';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput, type LayoutRunner } from '../../src/ai/propose/pipeline';
import { AiProposalFailedException } from '../../src/ai/propose/propose.errors';
import type { ProposalTrace, StageTrace } from '../../src/ai/propose/proposal-trace';
import { DEFAULT_OPTIONS } from '../../src/ai/propose/stage-runner';
import { relationsParserTolerant, type TolerantSets } from '../../src/ai/propose/stages/relations';
import { item, P, rectRoom } from './checklist-geometry';
import { measure } from './metrics';
import { briefAnswer, selectionAnswer, worldFor, type BenchItem, type BenchScene } from './scenes';

/*
 * Exact scenario (owner request "Arrange the furniture in this room logically."): ONE dining table 1.30 x 0.90, FOUR dining chairs, one sofa
 * 1.99 x 0.96, one TV unit 1.76 x 0.40 and one TV on the unit (8 floor/surface pieces; no coffee table, no rug) in the 5.0 x 6.5 m room of
 * tv-dining-rearrange.spec.ts / tv-dining-bad-start.spec.ts. Route: chat rearrange = PLACE_ONLY, allowMoveManual, no pins, no move targets.
 * Everything is inline, deterministic and offline: the relations model is a script (below), nothing is read from a capture at test time.
 * Conventions (scene-engine): an item faces (sin r, cos r); wall 0 is north (z = 0), 1 east (x = 5), 2 south (z = 6.5), 3 west (x = 0).
 */
export const H = Math.PI / 2;
export const ROOM = () => rectRoom(5, 6.5, { wall: 0, offset: 0.9, width: 0.9, height: 2.1 }, { wall: 2, offset: 2, width: 1.2 });
/** The unit's height (m): the TV must stand at this y. */
export const UNIT_HEIGHT = 0.5799346872472846;

const tvOn = (id: string, parent: string, x: number, z: number, rotationY: number): BenchItem =>
  ({ ...item(id, P.tv, x, z, rotationY, parent), position: { x, y: UNIT_HEIGHT, z } });
/** Dining table at (tx, tz) turned so its 1.30 m side runs along z, two chairs on each long side (the owner's 2 + 2 pattern). */
function dining(tx: number, tz: number): BenchItem[] {
  return [
    item('table', P.table130, tx, tz, H),
    item('chair-1', P.chair062, tx - 0.82, tz + 0.325, H), item('chair-2', P.chair062, tx - 0.82, tz - 0.325, H),
    item('chair-3', P.chair062, tx + 0.82, tz + 0.325, -H), item('chair-4', P.chair062, tx + 0.82, tz - 0.325, -H),
  ];
}
/**
 * GOOD start: sofa on the west wall facing east, TV unit + TV on the east wall facing it (both at z 4.875, the window end), the dining group
 * in the free north half (table (2.5, 1.8), within z 1.1-2.5) clear of the sight line (z 4.875) and of the door swing.
 */
export const GOOD_START = (): BenchItem[] => [
  ...dining(2.5, 1.8), item('sofa', P.sofa, 0.47861434195061814, 4.875, H), item('unit', P.tvUnit176, 4.7994743655359, 4.875, -H), tvOn('tv', 'unit', 4.7994743655359, 4.875, -H),
];
/**
 * AI-33 Phase 2 (design 8.4): a good start with NO gate violation and every designer check green. GOOD_START (sofa back on the west
 * wall) is 3.64 m front-to-screen: inside the D4 floor band but a comfort focalDistance (band 1.56-2.60 m for the 0.906 m TV) and outside
 * the bench's 1.5-3.5 m check. Here only the sofa moves: it floats at x 1.92 (same z 4.875, still facing east), 2.25 m from the screen;
 * the dining group stays at (2.5, 1.8), the TV unit + TV stay on the east wall. Measured 2026-12-02: functional.ok, 0 violations, sofa 0 deg,
 * sight line clear, chairs 21.6 deg / 0.060 m / pull-out 1.2 m, living-dining 1.43 m (asserted in exact-scenario-7.spec.ts).
 */
export const GOOD_START_FLOOR = (): BenchItem[] => GOOD_START().map((i) => (i.id === 'sofa' ? { ...i, position: { ...i.position, x: 1.92 } } : i));
/** BAD start (capture 0a300935): dining group in the middle at (3.05, 3.05), sofa (1.25, 6.02, pi) on the window wall, TV unit + TV (2.7, 0.2, 0) on the door wall. */
export const BAD_START = (): BenchItem[] => [
  item('table', P.table130, 3.0500236564455734, 3.0500011086463936, H),
  ...[[2.2301011073520574, 3.37500166296959, H], [2.2301011073520574, 2.725000554323197, H], [3.8699462055390894, 3.37500166296959, -H], [3.8699462055390894, 2.725000554323197, -H]]
    .map(([x, z, r], i) => item(`chair-${i + 1}`, P.chair062, x!, z!, r!)),
  item('sofa', P.sofa, 1.25, 6.021385658049382, -Math.PI), item('unit', P.tvUnit176, 2.7, 0.20052563446410002, 0), tvOn('tv', 'unit', 2.7, 0.20052563446410002, 0),
];

// -- scripted relations model --------------------------------------------------------------------------------------------------------------
type Row = { alias: string; category: string };
type Answer = object[];
/** A script answers for the rows of ONE request (`call` = 0 for the whole room, 1.. for later rest-solves) and may send several objects per item. */
export type Script = (c: { items: Row[]; call: number; ref: (category: string, index?: number) => string | undefined }) => Answer;
export interface ScriptRecord { call: number; rows: string[]; sent: unknown }
/** One `items` row of a relations request as the model receives it (`now` only with AI_RELATIONS_CONTEXT). */
export interface RelationsRequestRow { alias: string; slot: string; category: string; now?: { centreM: [number, number]; wall?: number; faces: string } }

/** Wraps a script as the FakeAi `relations` responder; `sent` collects the raw JSON of every call (what the model "emitted"). */
export function relationsResponder(script: Script, sent: ScriptRecord[], requests?: RelationsRequestRow[][]) {
  let call = 0;
  return (request: { messages: { content: { type: string; text?: string }[] }[] }) => {
    const block = request.messages[0]!.content[0]!;
    if (block.type !== 'text') throw new Error('Expected relations JSON');
    const data = JSON.parse(block.text!) as { items?: Row[]; fixed?: Row[]; part?: { others?: Row[] } };
    const items = data.items ?? [];
    requests?.push(items as unknown as RelationsRequestRow[]);
    const all = [...items, ...(data.fixed ?? []), ...(data.part?.others ?? [])];
    const ref = (category: string, index = 0) => all.filter((r) => r.category === category)[index]?.alias;
    const relations = script({ items, call, ref });
    sent.push({ call, rows: items.map((r) => `${r.alias}:${r.category}`), sent: relations });
    call++;
    return { relations };
  };
}

const chairChain = (items: Row[], ref: (c: string, i?: number) => string | undefined, zone?: string) => items.filter((r) => r.category === 'sandalye').map((r, n, all) => {
  const host = n < 2 ? ref('yemek-masasi') : all[n - 2]!.alias;
  return { item: r.alias, ...(host ? { beside: { itemId: host, side: n % 2 ? 'right' : 'left', gapM: 0.1 } } : {}), ...(zone ? { zone } : {}) };
});

/**
 * BAD start, "as the model sent it" (0a300935 stage-0001 + stage-0002, coffee table and rug dropped; `bad(false)` = the same answers as the model
 * INTENDED them, one object per item, nothing glued): whole room: table in z-sw, chairs
 * chained beside it, the sofa's `facing` glued into its zone string, TV unit against wall 1 in z-ne. Rest-solves: the sofa as TWO objects
 * ({zone} and {facing}), the TV unit against and centred on wall 1.
 */
export const bad = (asSent: boolean): Script => ({ items, call, ref }) => items.flatMap((r): Answer => {
  const unit = ref('tv-unitesi');
  switch (r.category) {
    case 'yemek-masasi': return [{ item: r.alias, zone: 'z-sw' }];
    case 'sandalye': return chairChain(items, ref).filter((c) => c.item === r.alias);
    case 'kanepe':
      if (!asSent) return [{ item: r.alias, zone: call === 0 ? 'z-nw' : 'z-left', facing: unit }]; // as intended: one object, nothing glued
      return call === 0 ? [{ item: r.alias, zone: `z-nw','facing':'${unit}` }] : [{ item: r.alias, zone: 'z-left' }, { item: r.alias, facing: unit }];
    case 'tv-unitesi': return [call === 0 ? { item: r.alias, against: { wallIndex: 1 }, zone: 'z-ne' } : { item: r.alias, against: { wallIndex: 1 }, centeredOn: { type: 'wall', wallIndex: 1 }, zone: 'z-right' }];
    case 'televizyon': return [{ item: r.alias, onSurface: unit }];
    default: return [{ item: r.alias }];
  }
});
export const BAD_AS_SENT = bad(true), BAD_CLEAN = bad(false);

/**
 * GOOD start, "as the model sent it" (013a8fe8 stage-0001, coffee table and rug dropped): whole room: dining in z-ne (chairs beside the table
 * left / right, the other two bare in the zone), sofa facing the TV unit in z-centre with no wall, TV unit against wall 3 facing the sofa.
 * Rest-solves (013a8fe8 later answers): sofa against the window wall in z-sw as TWO objects ({against, centeredOn} and {facing}), the TV unit
 * against the door wall in z-nw facing the sofa.
 */
export const GOOD_AS_SENT: Script = ({ items, call, ref }) => items.flatMap((r): Answer => {
  const unit = ref('tv-unitesi'), sofa = ref('kanepe'), table = ref('yemek-masasi');
  switch (r.category) {
    case 'yemek-masasi': return [{ item: r.alias, zone: 'z-ne' }];
    case 'sandalye': {
      const n = items.filter((x) => x.category === 'sandalye').findIndex((x) => x.alias === r.alias);
      return [n < 2 && table ? { item: r.alias, beside: { itemId: table, side: n ? 'right' : 'left', gapM: 0.1 }, zone: 'z-ne' } : { item: r.alias, zone: 'z-ne' }];
    }
    case 'kanepe': return call === 0 ? [{ item: r.alias, facing: unit, zone: 'z-centre' }]
      : [{ item: r.alias, against: { wallIndex: 2 }, centeredOn: { type: 'zone', zoneId: 'z-sw' } }, { item: r.alias, facing: unit }];
    case 'tv-unitesi': return [call === 0 ? { item: r.alias, against: { wallIndex: 3 }, facing: sofa } : { item: r.alias, against: { wallIndex: 0 }, centeredOn: { type: 'zone', zoneId: 'z-nw' }, facing: sofa }];
    case 'televizyon': return [{ item: r.alias, onSurface: unit }];
    default: return [{ item: r.alias }];
  }
});
/** The same answers with one object per item (the sofa's two later objects merged). */
export const GOOD_CLEAN: Script = (c) => {
  const out = GOOD_AS_SENT(c) as { item: string }[];
  const merged: Record<string, unknown>[] = [];
  for (const o of out) {
    const same = merged.find((m) => m.item === o.item);
    if (same) Object.assign(same, o); else merged.push({ ...o });
  }
  return merged;
};

// -- running the real proposal pipeline ------------------------------------------------------------------------------------------------------
/**
 * 'on' = AI_SEATING_GROUPS + AI_DESIGN_RULES=active (the functional quality gate in shadow; a shell AI_DESIGN_RULES_OVERRIDES is passed through, so
 * a bench run with `quality.floor:active` arms the gate here too); 'active' = 'on' with the gate enforcing (`quality.floor:active`);
 * 'on-gate-off' = 'on' with the gate switched off (`quality.floor:off`), the reference for "shadow changes nothing"; 'off' = code defaults;
 * 'on-context' = 'on' + AI_RELATIONS_CONTEXT=1 (the moved items' current poses in the relations message).
 * 'on-graph' / 'off-graph' = 'on' / 'off' + AI_RELATION_GRAPH=shadow (AI-33 Phase 2: the relation graph traced on 'hard-check'; placement unchanged).
 * '<on|off>-score-shadow' / '<on|off>-score-exp' = 'on' / 'off' + AI_GLOBAL_LAYOUT_SCORE=shadow / experimental (AI-33 Phase 3: the candidate pool;
 * shadow traces `layoutScore` on 'hard-check' and changes nothing, experimental ships the selector's winner).
 */
export type FlagState = 'on' | 'off' | 'active' | 'on-gate-off' | 'on-context' | 'on-graph' | 'off-graph' | 'off-score-shadow' | 'off-score-exp' | 'on-score-shadow' | 'on-score-exp';
const FLAG_KEYS = ['AI_SEATING_GROUPS', 'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES', 'AI_SEATING_GENERATOR', 'AI_PLACE_VIA_GENERATOR', 'AI_PLACE_MIXED_DINING', 'AI_RELATIONS_CONTEXT', 'AI_RELATION_GRAPH', 'AI_GLOBAL_LAYOUT_SCORE'] as const;
/** The flags-on / flags-off base of a flag state (the score arms ride on 'on' / 'off'). */
export const baseFlagsOf = (flags: FlagState): FlagState => (flags.startsWith('off') ? 'off' : flags.startsWith('on-score') ? 'on' : flags);
const SHELL_OVERRIDES = process.env.AI_DESIGN_RULES_OVERRIDES;
/** The process environment is global: runs are serialised through this chain. */
let chain: Promise<unknown> = Promise.resolve();
async function withFlags<T>(flags: FlagState, body: () => Promise<T>): Promise<T> {
  const saved = FLAG_KEYS.map((k) => [k, process.env[k]] as const);
  for (const k of FLAG_KEYS) delete process.env[k];
  if (!flags.startsWith('off')) Object.assign(process.env, { AI_SEATING_GROUPS: 'true', AI_DESIGN_RULES: 'active' });
  if (flags === 'on-graph' || flags === 'off-graph') process.env.AI_RELATION_GRAPH = 'shadow';
  if (flags.endsWith('-score-shadow')) process.env.AI_GLOBAL_LAYOUT_SCORE = 'shadow';
  if (flags.endsWith('-score-exp')) process.env.AI_GLOBAL_LAYOUT_SCORE = 'experimental';
  if ((flags === 'on' || flags === 'on-graph' || flags.startsWith('on-score')) && SHELL_OVERRIDES) process.env.AI_DESIGN_RULES_OVERRIDES = SHELL_OVERRIDES;
  if (flags === 'active') process.env.AI_DESIGN_RULES_OVERRIDES = 'quality.floor:active';
  if (flags === 'on-gate-off') process.env.AI_DESIGN_RULES_OVERRIDES = 'quality.floor:off';
  if (flags === 'on-context') process.env.AI_RELATIONS_CONTEXT = '1';
  try { return await body(); } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

export interface Run {
  scene: BenchScene; start: SceneDocument; final: SceneDocument; dims: Map<string, ProductDims>; room: ReturnType<typeof ROOM>;
  unplaced: { itemId?: string | null; reason: string }[]; completed: boolean; failure: string | null;
  mandatory: ReturnType<typeof measure>['mandatory']; inaccessibleOpeningIds: string[]; events: ProposalTrace[];
  sent: ScriptRecord[]; stages: StageTrace[]; solveMs: number;
  /** The `items` rows of every relations request, in call order. */
  requests: RelationsRequestRow[][];
  /** Response warning codes (AI-32: LAYOUT_QUALITY_FLOOR when the enforced gate could not resolve a floor violation). */
  warnings: string[];
  core?: Awaited<ReturnType<ProposalPipeline['run']>>;
}

/** `observe: false` runs without any observer (no proposal or stage events; shadow modes then behave as off). */
export function runCase(id: string, start: BenchItem[], script: Script, flags: FlagState, opts: { observe?: boolean; layout?: LayoutRunner } = {}): Promise<Run> {
  const next = chain.then(() => withFlags(flags, async () => {
    const room = ROOM();
    const scene: BenchScene = { id, flow: 'A', roomType: 'LIVING', room, items: start, fixed: [], pins: [], balconyOpeningIds: [], expectedReference: null, script: 'exact-7', expectedFailure: false };
    const { world, working } = worldFor(scene), usage = new FakeUsage();
    const sent: ScriptRecord[] = [], stages: StageTrace[] = [], events: ProposalTrace[] = [], requests: RelationsRequestRow[][] = [];
    const ai = new FakeAi(usage, { brief: () => briefAnswer(scene), selection: selectionAnswer, relations: relationsResponder(script, sent, requests) as never, 'layout-repair': () => ({ relations: [] }) });
    const pipeline = new ProposalPipeline({ ai, usage, model: usage.model, products: world.productsPort as never, candidates: world.candidates, catalog: world.catalog,
      layout: opts.layout ?? inlineLayoutRunner, ...(opts.observe === false ? {} : { observe: { proposal: (event: ProposalTrace) => events.push(event), stage: (event: StageTrace) => stages.push(event) } }) }, { ...DEFAULT_OPTIONS, existingSuggestions: false });
    const input: PipelineInput = {
      roomId: uuid(1), designId: uuid(2), userId: 'exact7-user', baseVersion: 1, operationId: `prop-${id.padEnd(10, '0').slice(0, 24)}`,
      mode: 'PLACE_ONLY', allowMoveManual: true, room, working, stored: working, priceBand: null, brief: 'Arrange the furniture in this room logically.', startedAt: Date.now(),
      pinned: [], lease: { subject: 'exact7', renew: async () => undefined, release: async () => undefined }, maxNewItems: null, styles: ['modern'], existingSuggestions: false,
      roomContext: { roomType: 'LIVING', openings: room.openings.map(({ id: openingId }) => ({ id: openingId, leadsTo: 'unknown' as const })), servingSources: [] },
    };
    let core: Awaited<ReturnType<ProposalPipeline['run']>> | undefined, failure: string | null = null;
    const t0 = performance.now();
    try { core = await pipeline.run(input); } catch (error) {
      if (!(error instanceof AiProposalFailedException)) throw error;
      failure = error.reason;
    }
    const solveMs = performance.now() - t0;
    const final = core?.scene ?? working;
    const catalog = await world.catalog.catalogForProductIds([...working.items, ...final.items].map((i) => i.productId));
    const unplaced = core?.unplaced ?? [];
    const m = measure(scene, working, final, catalog.dims, { items: [] }, unplaced, !!core, new Set(core?.aiItemIds ?? []));
    return { scene, start: working, final, dims: catalog.dims, room, unplaced, completed: !!core, failure, mandatory: m.mandatory, inaccessibleOpeningIds: m.inaccessibleOpeningIds, events, sent, stages, solveMs, requests,
      core, warnings: core?.warnings.map((w) => w.code) ?? [] };
  }));
  chain = next.catch(() => undefined);
  return next;
}

// -- measurements ------------------------------------------------------------------------------------------------------------------------------
type Piece = { item: PlacedItem; slug: string; dims: ProductDims; poly: Vec2[]; c: Vec2; face: Vec2 };
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const deg = (rad: number) => rad * 180 / Math.PI;
const r2 = (n: number) => Math.round(n * 10_000) / 10_000;
const angleFrom = (p: Piece, target: Vec2) => {
  const d: Vec2 = [target[0] - p.c[0], target[1] - p.c[1]], l = Math.hypot(d[0], d[1]) || 1;
  return deg(Math.acos(Math.max(-1, Math.min(1, dot(p.face, [d[0] / l, d[1] / l])))));
};
function inside(p: Vec2, poly: readonly Vec2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

export interface Metrics {
  completed: boolean; failure: string | null; placed: number; unplacedCount: number; solveMs: number;
  sofaFacingErrorToTvDeg: number | null; sofaFrontToTvM: number | null; sofaFrontToScreenSegmentM: number | null; sightLineClear: boolean | null; sightBlockers: string[];
  tvParentIsUnit: boolean | null; tvAnchor: string | null; tvY: number | null; tvCentreOffsetM: number | null;
  chairs: { facingErrorToTableDeg: number; gapToTableEdgeM: number; pullOutBehindM: number }[];
  minLivingDiningGapM: number | null;
  issues: string[]; blockIssues: string[]; overlapIssues: string[]; lost: string[];
  openingAccess: boolean; inaccessibleOpeningIds: string[]; mandatory: Record<string, boolean>;
  poses: Record<string, [number, number, number]>;
}

export function metricsOf(run: Run, which: 'final' | 'start' = 'final'): Metrics {
  const scene = which === 'final' ? run.final : run.start;
  const polygon = run.room.floorPolygon as Vec2[];
  const pieces = scene.items.flatMap((it): Piece[] => {
    const dims = run.dims.get(it.productId);
    if (!dims || it.anchor === 'CEILING') return [];
    const rot = placedItemRotationY(it, polygon);
    return [{ item: it, slug: dims.categorySlug ?? '', dims, poly: footprintCorners(footprintOf(it, dims, polygon)), c: [it.position.x, it.position.z], face: [Math.sin(rot), Math.cos(rot)] }];
  });
  const of = (...slugs: string[]) => pieces.filter((p) => slugs.includes(p.slug));
  const sofa = of('kanepe')[0], unit = of('tv-unitesi')[0], tv = of('televizyon')[0], table = of('yemek-masasi')[0], chairs = of('sandalye');
  const screen = tv ?? unit;
  const validation = validateScene(run.room, scene, run.dims);
  const issues = validation.issues.map((i) => `${i.code}:${i.severity}(${i.itemIds.join(',')})`);
  const living = [sofa, unit, tv].filter((p): p is Piece => !!p), diners = [table, ...chairs].filter((p): p is Piece => !!p);
  let sightBlockers: string[] = [], segment: number | null = null;
  if (sofa && screen) {
    const from: Vec2 = [sofa.c[0] + sofa.face[0] * sofa.dims.depth / 2, sofa.c[1] + sofa.face[1] * sofa.dims.depth / 2];
    const to: Vec2 = [screen.c[0] + screen.face[0] * screen.dims.depth / 2, screen.c[1] + screen.face[1] * screen.dims.depth / 2];
    segment = Math.hypot(to[0] - from[0], to[1] - from[1]);
    sightBlockers = diners.filter((p) => segmentHitsConvex(from, to, p.poly)).map((p) => p.slug);
  }
  const startIds = new Set(run.start.items.map((i) => i.id)), finalIds = new Set(run.final.items.map((i) => i.id));
  const pullOut = (c: Piece) => {
    const back: Vec2 = [c.c[0] - c.face[0] * c.dims.depth / 2, c.c[1] - c.face[1] * c.dims.depth / 2];
    let free = 0;
    for (let t = 0.02; t <= 1.2 + 1e-9; t += 0.02) {
      const at: Vec2 = [back[0] - c.face[0] * t, back[1] - c.face[1] * t];
      if (!inside(at, polygon) || pieces.some((o) => o !== c && o.item.anchor === 'FLOOR' && o.slug !== 'hali' && inside(at, o.poly))) break;
      free = t;
    }
    return r2(free);
  };
  return {
    completed: run.completed, failure: run.failure, placed: scene.items.filter((i) => i.anchor !== 'CEILING').length, unplacedCount: run.unplaced.length, solveMs: Math.round(run.solveMs),
    sofaFacingErrorToTvDeg: sofa && screen ? r2(angleFrom(sofa, screen.c)) : null,
    sofaFrontToTvM: sofa && screen ? r2(polygonDistance(sofa.poly, screen.poly)) : null,
    sofaFrontToScreenSegmentM: segment === null ? null : r2(segment),
    sightLineClear: sofa && screen ? sightBlockers.length === 0 : null, sightBlockers,
    tvParentIsUnit: tv && unit ? tv.item.parentItemId === unit.item.id : null, tvAnchor: tv?.item.anchor ?? null, tvY: tv ? r2(tv.item.position.y) : null,
    tvCentreOffsetM: tv && unit ? r2(Math.hypot(tv.c[0] - unit.c[0], tv.c[1] - unit.c[1])) : null,
    chairs: table ? chairs.map((c) => ({ facingErrorToTableDeg: r2(angleFrom(c, table.c)), gapToTableEdgeM: r2(polygonDistance(c.poly, table.poly)), pullOutBehindM: pullOut(c) })) : [],
    minLivingDiningGapM: living.length && diners.length ? r2(Math.min(...living.flatMap((a) => diners.map((b) => polygonDistance(a.poly, b.poly))))) : null,
    issues, blockIssues: issues.filter((i) => i.includes(':BLOCK')), overlapIssues: issues.filter((i) => /OVERLAP/.test(i)),
    lost: [...startIds].filter((id) => !finalIds.has(id)),
    openingAccess: run.mandatory.openingAccess, inaccessibleOpeningIds: run.inaccessibleOpeningIds, mandatory: run.mandatory,
    poses: Object.fromEntries(pieces.map((p) => [p.item.id, [r2(p.item.position.x), r2(p.item.position.z), r2(p.item.rotationY)] as [number, number, number]])),
  };
}

// -- what the real tolerant parser keeps of the raw answers -------------------------------------------------------------------------------------
/** The 8 aliases of the exact scenario: a1 table, a2-a5 chairs, a6 sofa, a7 TV unit, a8 TV; zones as the server offers them. */
export const PARSER_SETS = (): TolerantSets => ({
  items: new Set(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']), refs: new Set(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']), openings: new Set(['o1', 'o2']), windowAliases: new Set(['o2']),
  zones: new Set(['z-left', 'z-right', 'z-top', 'z-bottom', 'z-nw', 'z-ne', 'z-sw', 'z-se', 'z-centre']), wallCount: 4,
  anchors: new Map([['a1', ['FLOOR']], ['a2', ['FLOOR']], ['a3', ['FLOOR']], ['a4', ['FLOOR']], ['a5', ['FLOOR']], ['a6', ['FLOOR']], ['a7', ['FLOOR']], ['a8', ['SURFACE', 'WALL']]] as never),
  curtains: new Set(),
});
export const parseRaw = (relations: unknown[]) => relationsParserTolerant(PARSER_SETS(), { minUsableShare: 0.5, max: 64 })({ relations });

// -- AI-32 Phase 1: the functional quality gate's verdict --------------------------------------------------------------------------------------
export interface GateVerdict {
  ok: boolean; floor: string[]; comfort: string[]; geometricOk: boolean;
  /** Functional evaluation only (no validateScene), and the whole call including the geometric check, in ms. */
  functionalMs: number; totalMs: number;
}
const verdictOf = (r: LayoutQualityReport) => ({
  ok: r.functional.ok, geometricOk: r.geometric.ok,
  floor: r.functional.violations.filter((v) => v.severity === 'floor').map((v) => `${v.ruleId}:${v.itemIds[0]}(${Math.round(v.evidence.measured * 1000) / 1000})`),
  comfort: r.functional.violations.filter((v) => v.severity === 'comfort').map((v) => `${v.ruleId}:${v.itemIds[0]}`),
});
/** The gate on a run's final scene, computed by the bench whatever the flags were (a rearrange: every start item in scope, the start as baseline). */
export function gateOf(run: Run, which: 'final' | 'start' = 'final'): GateVerdict {
  const scene = which === 'final' ? run.final : run.start;
  const ctx = { room: run.room, products: run.dims, mode: 'full' as const, scope: new Set(run.start.items.map((i) => i.id)), ...(which === 'final' ? { baseline: run.start } : {}) };
  const functional = evaluateLayoutQuality(scene, { ...ctx, geometric: false });
  const t0 = performance.now();
  const full = evaluateLayoutQuality(scene, ctx);
  return { ...verdictOf(full), functionalMs: functional.metrics.ms ?? 0, totalMs: Math.round((performance.now() - t0) * 1000) / 1000 };
}
/** What the pipeline itself traced on the 'hard-check' event (absent when the gate is off). */
export function tracedGate(run: Run): { mode: string; ok: boolean; floor: string[]; ms: number } | null {
  const q = run.events.find((e) => e.phase === 'hard-check')?.quality as { mode: string; functional: LayoutQualityReport['functional']; metrics: LayoutQualityReport['metrics'] } | undefined;
  if (!q) return null;
  return { mode: q.mode, ok: q.functional.ok, floor: q.functional.violations.filter((v) => v.severity === 'floor').map((v) => `${v.ruleId}:${v.itemIds[0]}`), ms: q.metrics.ms ?? 0 };
}
/** The seating record's per-decision gate verdicts (`qualityShadow`). */
export const shadowEntries = (run: Run): unknown[] => ((run.events.find((e) => e.phase === 'seating')?.seating as { qualityShadow?: unknown[] } | undefined)?.qualityShadow ?? []);
/** The shadow-mode trace objects read by the bench specs; only the fields the specs touch are named. */
export type LayoutTrace = { error?: unknown; counts: Record<string, number>; groups: { kind: string }[]; diff: unknown; ms: Record<string, number>; candidates: { legacy?: true; baseline?: true }[]; winner: string; changed: boolean; [k: string]: unknown };
/** AI-33 Phase 2: the relation graph shadow the pipeline traced on 'hard-check' (absent unless AI_RELATION_GRAPH=shadow). */
export const tracedGraph = (run: Run): LayoutTrace | null =>
  (run.events.find((e) => e.phase === 'hard-check')?.graph as LayoutTrace | undefined) ?? null;

/** AI-33 Phase 3: the candidate pool's selection trace on 'hard-check' (absent unless AI_GLOBAL_LAYOUT_SCORE is shadow / experimental). */
export const tracedScore = (run: Run): LayoutTrace | null =>
  (run.events.find((e) => e.phase === 'hard-check')?.layoutScore as LayoutTrace | undefined) ?? null;

/** Displacement of every start item in the final scene: max metres, max degrees, and the ids that moved more than 5 cm or turned more than 5 deg. */
export const movementOf = (r: Pick<Run, 'start' | 'final'>) => {
  const before = new Map(r.start.items.map((i) => [i.id, i]));
  const moves = r.final.items.flatMap((i) => {
    const b = before.get(i.id);
    if (!b) return [];
    const d = Math.hypot(i.position.x - b.position.x, i.position.z - b.position.z);
    const rot = Math.abs(((i.rotationY - b.rotationY + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * 180 / Math.PI;
    return [{ id: i.id, m: Math.round(d * 1000) / 1000, deg: Math.round(rot * 10) / 10 }];
  });
  const moved = moves.filter((x) => x.m > 0.05 || x.deg > 5);
  return { maxM: Math.max(0, ...moves.map((x) => x.m)), maxDeg: Math.max(0, ...moves.map((x) => x.deg)), moved: moved.map((x) => x.id).sort(), moves };
};
