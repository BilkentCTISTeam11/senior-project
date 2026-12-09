import {
  betweenProjection, centreDistance, displacementAlong, footprintGap, movementAlong, rectZoneCentre, roomDiagonal, r3, viewDirection, worldDirection,
  type Pose, type Size, type Vec2,
} from './geometry';

/*
 * RenodaBench targeted-command cases. A case is data plus two independent judges:
 *   (a) semantic: the destination clauses that reach LayoutInput equal `expectedClauses` (checked by the spec on the layout capture);
 *   (b) geometric: `geometric(measure)` looks only at start/final poses and footprint sizes (geometry.ts), never at the objective.
 * Items are addressed by their id, which doubles as the scene key. Scenes are inline and deterministic (no catalogue, no DB, no model).
 */
export type Outcome = 'satisfied' | 'reduced' | 'partial' | 'unsupported' | 'infeasible' | 'unresolved' | 'recovery_needed';
export type Amount = 'slight' | 'little' | 'default' | 'significant';
export type Clause =
  | { kind: 'closer' | 'farther'; referenceId: string; amount?: Amount }
  | { kind: 'near'; referenceId: string }
  | { kind: 'distance'; referenceId: string; distanceM: number }
  | { kind: 'displacement'; distanceM?: number; amount?: Amount; referenceId?: string; direction?: string; frame?: 'view' | 'world' | 'reference' }
  | { kind: 'between'; referenceId: string; otherReferenceId: string };

export interface ProductSpec { category: string; dims: [number, number, number]; fixtureType?: 'FLOOR_LAMP' }
export interface ItemSpec { id: string; product: string; x: number; z: number; rotationY?: number }
export interface SceneSpec { name: string; room: { w: number; d: number }; items: ItemSpec[] }

const H = Math.PI / 2;
export const PRODUCTS: Record<string, ProductSpec> = {
  tv: { category: 'tv-unitesi', dims: [1.6, 0.4, 0.5] },
  sofa: { category: 'kanepe', dims: [2.0, 0.9, 0.85] },
  table: { category: 'sehpa', dims: [1.0, 0.6, 0.4] },
  chair: { category: 'berjer', dims: [0.8, 0.8, 0.9] },
  lamp: { category: 'lambader', dims: [0.4, 0.4, 1.6], fixtureType: 'FLOOR_LAMP' },
  shelf: { category: 'kitaplik', dims: [0.7, 0.35, 1.6] },
  rug: { category: 'hali', dims: [2.4, 1.7, 0.01] },
};
const tv = (): ItemSpec => ({ id: 'tv-1', product: 'tv', x: 6.8, z: 2.5, rotationY: -H });
const sofa = (): ItemSpec => ({ id: 'sofa-1', product: 'sofa', x: 1.3, z: 2.5, rotationY: H });
const table = (x = 4.2): ItemSpec => ({ id: 'table-1', product: 'table', x, z: 2.5, rotationY: H });
const chair = (x = 3.9, z = 0.9, rotationY = 0): ItemSpec => ({ id: 'chair-1', product: 'chair', x, z, rotationY });
const lamp = (): ItemSpec => ({ id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.3 });
/** 7 x 5 m living room; TV unit (face at x=6.6) on the east wall, table 2.1 m from it. */
export const SCENES = {
  living: { name: 'living', room: { w: 7, d: 5 }, items: [tv(), sofa(), table(), chair(), lamp()] },
  between: { name: 'between', room: { w: 7, d: 5 }, items: [tv(), sofa(), chair(3.9, 4.1, Math.PI), lamp()] },
  /** Table already in the north-west corner: the farthest footprint position from the TV unit (gap 6.04 m); `farther` cannot progress. */
  corner: { name: 'corner', room: { w: 7, d: 5 }, items: [tv(), sofa(), { id: 'table-1', product: 'table', x: 0.31, z: 0.51, rotationY: H }, chair(), lamp()] },
  /** Table already touching the TV unit (footprint gap 0). */
  touching: { name: 'touching', room: { w: 7, d: 5 }, items: [tv(), sofa(), table(6.3), chair(), lamp()] },
  /** Floor lamp 0.07 m from the TV unit (footprint gap): a default (0.20 m) closer can give at most 0.07 m. */
  nearTv: { name: 'nearTv', room: { w: 7, d: 5 }, items: [tv(), sofa(), table(), chair(), { id: 'lamp-1', product: 'lamp', x: 6.35, z: 3.55 }] },
  crowded: {
    name: 'crowded', room: { w: 7, d: 5 },
    items: [tv(), sofa(), table(), chair(), lamp(),
      { id: 'chair-2', product: 'chair', x: 3.9, z: 4.1, rotationY: Math.PI },
      { id: 'shelf-1', product: 'shelf', x: 2.0, z: 0.2, rotationY: 0 },
      { id: 'shelf-2', product: 'shelf', x: 2.8, z: 0.2, rotationY: 0 },
      { id: 'shelf-3', product: 'shelf', x: 6.8, z: 0.4, rotationY: -H }],
  },
} satisfies Record<string, SceneSpec>;
export type SceneName = keyof typeof SCENES;

/** What a geometric judge sees. Poses are `start` (input scene) and `final` (scene returned by the pipeline). */
export interface Measure {
  moved: string; reference?: string;
  start: Record<string, Pose>; final: Record<string, Pose>; size: Record<string, Size>;
  room: Vec2[]; zones: { id: string; polygon: Vec2[] }[];
  gap: (a: string, b: string, when: 'start' | 'final') => number;
}
export interface Geo { ok: boolean; metrics: Record<string, number | string | boolean>; summary: string }

export interface A5Helpers {
  /** Alias of the (first) moved item, `a1`. */
  moved: string;
  /** Alias of a fixed scene item as the model sees it (request-local `eN`). */
  fixed: (id: string) => string;
  zoneIds: string[];
}

export interface BenchCase {
  id: string;
  title: string;
  briefTr?: string;
  briefEn?: string;
  /** Which brief the run uses. */
  lang: 'tr' | 'en';
  scene: SceneName;
  moveItemIds: string[];
  /** Server-resolved reference item id (`moveReferenceItemId`); absent = the client could not resolve one. */
  reference?: string;
  /** S1.2.1: the two server-resolved references of a between request (`moveReferenceItemIds`); replaces `reference`. */
  references?: [string, string];
  /** What a correct model returns for A5 (`old` = the pre-destination style without a destination, where relevant). */
  a5: (h: A5Helpers) => { item: string; [k: string]: unknown };
  style: 'explicit' | 'old-style' | 'zone';
  /**
   * S1.4: the CANONICAL destination the chat tool would send (`PipelineInput.canonicalDestination`: engine clauses with real scene item ids).
   * A case that has it runs with the targeted executor on and must make ZERO A5 (relations) calls.
   */
  canonical?: Clause[];
  expectedClauses: Clause[];
  /** Expected centering/zone that must reach LayoutInput for the moved item. `none` = the item has neither. */
  expectedCentering: 'none' | { zoneId: string };
  expectedOutcome: Outcome;
  /** S1.2: camera heading sent with the request (radians); absent = none sent. */
  viewHeadingRad?: number;
  /** S1.2: the response `intentOutcome.status` expected (absent = not checked). */
  intentStatus?: Outcome;
  /** S1.2: metric name of the independent judge compared with `intentOutcome.items[0].achievedM` (+-0.01). */
  achievedMetric?: string;
  /** S1.2: response warning codes that must be present. */
  expectWarnings?: string[];
  /** S1.2.1: the `intentOutcome.recovery.reason` a recovery_needed case must report. */
  expectRecovery?: string;
  geometric: (m: Measure) => Geo;
  /** Targeted cases keep every other item at its exact input pose. Always checked; this only documents it. */
  note?: string;
}

// -- geometric judges -----------------------------------------------------------------------------------------------------------------
const TOL = 0.015;
const START_GAP = 2.1;

const closerJudge = (m: Measure): Geo => {
  const before = m.gap(m.moved, m.reference!, 'start'), after = m.gap(m.moved, m.reference!, 'final');
  const moved = Math.hypot(m.final[m.moved]!.x - m.start[m.moved]!.x, m.final[m.moved]!.z - m.start[m.moved]!.z);
  return {
    ok: after < before - 0.005 && moved >= 0.005,
    metrics: { gapBefore: r3(before), gapAfter: r3(after), progress: r3(before - after), translated: r3(moved) },
    summary: `gap ${r3(before)} -> ${r3(after)} m (progress ${r3(before - after)} m)`,
  };
};
const fartherJudge = (m: Measure): Geo => {
  const before = m.gap(m.moved, m.reference!, 'start'), after = m.gap(m.moved, m.reference!, 'final');
  return { ok: after > before + 0.005, metrics: { gapBefore: r3(before), gapAfter: r3(after), progress: r3(after - before) }, summary: `gap ${r3(before)} -> ${r3(after)} m` };
};
const nearJudge = (m: Measure): Geo => {
  const after = m.gap(m.moved, m.reference!, 'final');
  return { ok: after <= 0.6 + 1e-6, metrics: { gapBefore: r3(m.gap(m.moved, m.reference!, 'start')), gapAfter: r3(after), limit: 0.6 }, summary: `gap ${r3(after)} m <= 0.60` };
};
const distanceJudge = (target: number) => (m: Measure): Geo => {
  const after = m.gap(m.moved, m.reference!, 'final');
  return { ok: Math.abs(after - target) <= TOL, metrics: { target, gapAfter: r3(after), error: r3(after - target) }, summary: `gap ${r3(after)} m vs ${target} m (+-${TOL})` };
};
const displacementJudge = (distance: number) => (m: Measure): Geo => {
  const d = displacementAlong(m.start[m.moved]!, m.final[m.moved]!, m.start[m.reference!]!);
  return {
    ok: Math.abs(d.along - distance) <= TOL && d.lateral <= TOL,
    metrics: { target: distance, along: r3(d.along), lateral: r3(d.lateral), total: r3(d.total) },
    summary: `along ${r3(d.along)} m (target ${distance}), lateral ${r3(d.lateral)} m`,
  };
};
const holdsStill = (m: Measure): boolean => Math.hypot(m.final[m.moved]!.x - m.start[m.moved]!.x, m.final[m.moved]!.z - m.start[m.moved]!.z) < 1e-6;

const reachGap = (m: Measure): number => m.gap(m.moved, m.reference!, 'final');


// -- S1.2 judges (vague amounts and directions) ----------------------------------------------------------------------------------------
const amountJudge = (want: number, kind: 'closer' | 'farther' = 'closer') => (m: Measure): Geo => {
  const before = m.gap(m.moved, m.reference!, 'start'), after = m.gap(m.moved, m.reference!, 'final');
  const progress = kind === 'closer' ? before - after : after - before;
  return { ok: Math.abs(progress - want) <= TOL, metrics: { target: want, progress: r3(progress), gapBefore: r3(before), gapAfter: r3(after) },
    summary: `${kind} progress ${r3(progress)} m vs preferred ${want} (+-${TOL}); gap ${r3(before)} -> ${r3(after)}` };
};
const directionalJudge = (u: readonly [number, number], want: number, label: string) => (m: Measure): Geo => {
  const d = movementAlong(m.start[m.moved]!, m.final[m.moved]!, u);
  return { ok: Math.abs(d.along - want) <= TOL && d.lateral <= TOL, metrics: { target: want, along: r3(d.along), lateral: r3(d.lateral), total: r3(d.total) },
    summary: `${label}: along ${r3(d.along)} m (target ${want}), lateral ${r3(d.lateral)} m` };
};
const keptJudge = (m: Measure): Geo => ({ ok: holdsStill(m), metrics: { moved: !holdsStill(m) }, summary: holdsStill(m) ? 'item kept at its start pose' : 'item moved' });
const AMOUNT_ROWS: [Amount, number, string, string][] = [
  ['slight', 0.05, 'çok az', 'very slightly'], ['little', 0.10, 'biraz', 'a little'], ['default', 0.20, '', ''], ['significant', 0.30, 'çok daha', 'much'],
];
const amountCases = (): BenchCase[] => AMOUNT_ROWS.flatMap(([amount, want, tr, en]) => (['tr', 'en'] as const).map((lang): BenchCase => ({
  id: `amount-${amount}-explicit-${lang}`, lang, scene: 'living', style: 'explicit',
  title: `${lang === 'tr' ? 'TR' : 'EN'} vague amount "${lang === 'tr' ? tr || '(none)' : en || '(none)'}" -> closer amount ${amount}: footprint-gap progress ${want} m +-${TOL}`,
  briefTr: `Lambaderi TV ünitesine ${tr ? tr + ' ' : ''}yaklaştır.`, briefEn: `Move the floor lamp ${en ? en + ' ' : ''}closer to the TV unit.`,
  moveItemIds: ['lamp-1'], reference: 'tv-1',
  a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1'), amount }] }),
  expectedClauses: [{ kind: 'closer', referenceId: 'tv-1', amount }], expectedCentering: 'none', expectedOutcome: 'satisfied',
  intentStatus: 'satisfied', achievedMetric: 'progress', geometric: amountJudge(want),
})));
const fallbackAmountCases = (): BenchCase[] => AMOUNT_ROWS.filter(([a]) => a !== 'default').flatMap(([amount, want, tr, en]) => (['tr', 'en'] as const).map((lang): BenchCase => ({
  id: `amount-${amount}-fallback-${lang}`, lang, scene: 'living', style: 'old-style',
  title: `${lang === 'tr' ? 'TR' : 'EN'} fallback maps "${lang === 'tr' ? tr : en}" to amount ${amount} (A5 answered without a destination)`,
  briefTr: `Lambaderi TV ünitesine ${tr} yaklaştır.`, briefEn: `Move the floor lamp ${en} closer to the TV unit.`,
  moveItemIds: ['lamp-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
  expectedClauses: [{ kind: 'closer', referenceId: 'tv-1', amount }], expectedCentering: 'none', expectedOutcome: 'satisfied',
  intentStatus: 'satisfied', achievedMetric: 'progress', geometric: amountJudge(want),
})));
const viewCase = (o: { id: string; lang: 'tr' | 'en'; style: 'explicit' | 'old-style'; heading?: number; direction: 'left' | 'right' | 'forward' | 'backward';
  amount: Amount; brief: string; want: number }): BenchCase => {
  const clause = { kind: 'displacement' as const, direction: o.direction, frame: 'view' as const, amount: o.amount };
  const u = o.heading === undefined ? undefined : viewDirection(o.heading, o.direction);
  return {
    id: o.id, lang: o.lang, scene: 'living', style: o.style,
    title: `view frame "${o.direction}" amount ${o.amount} (${o.style}), heading ${o.heading ?? 'none'}: ${o.heading === undefined ? 'unsupported, never guessed' : `moves ${o.want} m along the independently derived direction`}`,
    briefTr: o.brief, briefEn: o.brief, moveItemIds: ['lamp-1'], ...(o.heading !== undefined ? { viewHeadingRad: o.heading } : {}),
    a5: h => o.style === 'explicit' ? ({ item: h.moved, destination: [clause] }) : ({ item: h.moved }),
    expectedClauses: [clause], expectedCentering: 'none', expectedOutcome: o.heading === undefined ? 'unsupported' : 'satisfied',
    intentStatus: o.heading === undefined ? 'unsupported' : 'satisfied', ...(u ? { achievedMetric: 'along' } : {}),
    geometric: u ? directionalJudge(u, o.want, `${o.direction}@${o.heading}`) : keptJudge,
  };
};

// -- S1.2.1 W2 -------------------------------------------------------------------------------------------------------------------------
/** Recovery-needed cases: nothing may move, the user is asked (response `intentOutcome.recovery`). */
const recoveryCase = (o: { id: string; lang: 'tr' | 'en'; scene?: SceneName; title: string; briefTr: string; briefEn: string; moveItemIds: string[]; reference?: string;
  references?: [string, string]; a5: BenchCase['a5']; reason: string; style?: BenchCase['style'] }): BenchCase => ({
  id: o.id, lang: o.lang, scene: o.scene ?? 'living', style: o.style ?? 'explicit', title: o.title, briefTr: o.briefTr, briefEn: o.briefEn,
  moveItemIds: o.moveItemIds, ...(o.reference ? { reference: o.reference } : {}), ...(o.references ? { references: o.references } : {}), a5: o.a5,
  expectedClauses: [], expectedCentering: 'none', expectedOutcome: 'recovery_needed', intentStatus: 'recovery_needed', expectRecovery: o.reason,
  expectWarnings: ['LAYOUT_INTENT_RECOVERY_NEEDED'], geometric: keptJudge, note: 'S1.2.1: scene returned unchanged, the user is asked',
});
const w2Cases = (): BenchCase[] => [
  // Unseen paraphrases: explicit answers (the amount word is the shared vocabulary's) and old-style answers (the fallback uses the same vocabulary).
  {
    id: 'w2-paraphrase-slight-tr', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'TR unseen paraphrase "azıcık yaklaştırır mısın" -> closer slight (0.05 m)',
    briefTr: 'Lambaderi TV ünitesine azıcık yaklaştırır mısın?', briefEn: 'Could you bring the floor lamp a tiny bit closer to the TV unit?',
    moveItemIds: ['lamp-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1'), amount: 'slight' }] }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1', amount: 'slight' }], expectedCentering: 'none', expectedOutcome: 'satisfied', intentStatus: 'satisfied', achievedMetric: 'progress', geometric: amountJudge(0.05),
  },
  {
    id: 'w2-paraphrase-barely-en-fallback', lang: 'en', scene: 'living', style: 'old-style',
    title: 'EN unseen paraphrase "barely closer" (A5 answered without a destination): the shared vocabulary maps it to slight (0.05 m)',
    briefEn: 'Please scoot the floor lamp barely closer to the TV unit.', briefTr: 'Lambaderi TV ünitesine hafifçe yaklaştır.',
    moveItemIds: ['lamp-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1', amount: 'slight' }], expectedCentering: 'none', expectedOutcome: 'satisfied', intentStatus: 'satisfied', achievedMetric: 'progress', geometric: amountJudge(0.05),
  },
  {
    id: 'w2-paraphrase-iyice-farther-tr-fallback', lang: 'tr', scene: 'living', style: 'old-style',
    title: 'TR unseen paraphrase "iyice uzaklaştır" (A5 answered without a destination): farther significant',
    briefTr: 'Sehpayı TV ünitesinden iyice uzaklaştır.', briefEn: 'Move the coffee table significantly farther from the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
    expectedClauses: [{ kind: 'farther', referenceId: 'tv-1', amount: 'significant' }], expectedCentering: 'none', expectedOutcome: 'satisfied', intentStatus: 'satisfied', achievedMetric: 'progress', geometric: amountJudge(0.30, 'farther'),
  },
  // Between with two references.
  {
    id: 'w2-between-tr', lang: 'tr', scene: 'between', style: 'explicit',
    title: 'TR between with two server-resolved references (kanepe ile berjerin arasına): lamp strictly between, lateral <= 0.10 m',
    briefTr: 'Lambaderi kanepe ile berjerin arasına koy.', briefEn: 'Put the floor lamp between the sofa and the armchair.',
    moveItemIds: ['lamp-1'], references: ['sofa-1', 'chair-1'],
    a5: h => ({ item: h.moved, destination: [{ kind: 'between', referenceId: h.fixed('chair-1'), otherReferenceId: h.fixed('sofa-1') }] }),
    expectedClauses: [{ kind: 'between', referenceId: 'chair-1', otherReferenceId: 'sofa-1' }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    geometric: m => {
      const p = betweenProjection(m.final[m.moved]!, m.final['sofa-1']!, m.final['chair-1']!);
      return { ok: p.t > 0 && p.t < 1 && p.lateral <= 0.10, metrics: { t: r3(p.t), lateral: r3(p.lateral) }, summary: `t=${r3(p.t)} lateral=${r3(p.lateral)} m` };
    },
  },
  recoveryCase({
    id: 'w2-between-one-reference-en', lang: 'en', scene: 'between', title: 'between asked but only one reference resolved: MISSING_REFERENCE, never invent the second, scene kept',
    briefEn: 'Put the floor lamp between the sofa and the armchair.', briefTr: 'Lambaderi kanepe ile berjerin arasına koy.', moveItemIds: ['lamp-1'], reference: 'sofa-1',
    a5: h => ({ item: h.moved, destination: [{ kind: 'near', referenceId: h.fixed('sofa-1') }] }), reason: 'MISSING_REFERENCE',
  }),
  recoveryCase({
    id: 'w2-between-no-reference-tr', lang: 'tr', scene: 'between', title: 'between asked, no reference resolved at all: MISSING_REFERENCE',
    briefTr: 'Lambaderi kanepe ile berjerin arasına koy.', briefEn: 'Put the floor lamp between the sofa and the armchair.', moveItemIds: ['lamp-1'],
    a5: h => ({ item: h.moved }), reason: 'MISSING_REFERENCE',
  }),
  recoveryCase({
    id: 'w2-between-answer-lacks-clause-en', lang: 'en', scene: 'between', title: 'two references resolved, but the model answered near instead of between: MISSING_DESTINATION',
    briefEn: 'Put the floor lamp between the sofa and the armchair.', briefTr: 'Lambaderi kanepe ile berjerin arasına koy.', moveItemIds: ['lamp-1'], references: ['sofa-1', 'chair-1'],
    a5: h => ({ item: h.moved, destination: [{ kind: 'near', referenceId: h.fixed('sofa-1') }] }), reason: 'MISSING_DESTINATION',
  }),
  // Numeric displacement: the destination clause must carry the brief's quantity.
  {
    id: 'w2-numeric-mm-en', lang: 'en', scene: 'living', style: 'explicit',
    title: 'EN 150 mm toward the TV unit: mm converts to 0.15 m and passes the semantic check',
    briefEn: 'Slide the coffee table 150 mm toward the TV unit.', briefTr: 'Sehpayı TV ünitesine doğru 150 mm kaydır.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'displacement', distanceM: 0.15, direction: 'toward', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'displacement', distanceM: 0.15, direction: 'toward', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: displacementJudge(0.15),
  },
  {
    id: 'w2-numeric-decimal-comma-tr', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'TR "0,3 m kuzeye": decimal comma and unit m pass the semantic check; 0.30 m north',
    briefTr: 'Lambaderi 0,3 m kuzeye kaydır.', briefEn: 'Move the floor lamp 0.3 m north.',
    moveItemIds: ['lamp-1'], a5: h => ({ item: h.moved, destination: [{ kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.3 }] }),
    expectedClauses: [{ kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.3 }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    intentStatus: 'satisfied', achievedMetric: 'along', geometric: directionalJudge(worldDirection('north'), 0.3, 'north'),
  },
  recoveryCase({
    id: 'w2-numeric-missing-destination-en', lang: 'en', title: 'live baseline rel-displace-toward-10cm:en: the answer has zone/centeredOn keys and no destination: MISSING_DESTINATION, scene kept',
    briefEn: 'Move the coffee table 10 cm toward the TV unit.', briefTr: 'Sehpayı TV ünitesine doğru 10 cm kaydır.', moveItemIds: ['table-1'], reference: 'tv-1', style: 'zone',
    a5: h => ({ item: h.moved, centeredOn: { type: 'zone', zoneId: 'z-right' }, zone: 'z-right' }), reason: 'MISSING_DESTINATION',
  }),
  recoveryCase({
    id: 'w2-numeric-missing-quantity-tr', lang: 'tr', title: '10 cm in the brief, a closer clause without distance: MISSING_QUANTITY (the number is not invented from the brief)',
    briefTr: 'Sehpayı TV ünitesine doğru 10 cm kaydır.', briefEn: 'Move the coffee table 10 cm toward the TV unit.', moveItemIds: ['table-1'], reference: 'tv-1',
    a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] }), reason: 'MISSING_QUANTITY',
  }),
  recoveryCase({
    id: 'w2-numeric-wrong-quantity-en', lang: 'en', title: '10 cm in the brief, the clause says 0.25 m: the quantity disagrees, MISSING_QUANTITY',
    briefEn: 'Move the coffee table 10 cm toward the TV unit.', briefTr: 'Sehpayı TV ünitesine doğru 10 cm kaydır.', moveItemIds: ['table-1'], reference: 'tv-1',
    a5: h => ({ item: h.moved, destination: [{ kind: 'displacement', distanceM: 0.25, direction: 'toward', referenceId: h.fixed('tv-1') }] }), reason: 'MISSING_QUANTITY',
  }),
  recoveryCase({
    id: 'w2-numeric-wrong-unit-tr', lang: 'tr', title: '"2 santim" in the brief, the clause says 2 m (unit confusion): MISSING_QUANTITY',
    briefTr: 'Sehpayı TV ünitesine doğru 2 santim kaydır.', briefEn: 'Move the coffee table 2 cm toward the TV unit.', moveItemIds: ['table-1'], reference: 'tv-1',
    a5: h => ({ item: h.moved, destination: [{ kind: 'displacement', distanceM: 2, direction: 'toward', referenceId: h.fixed('tv-1') }] }), reason: 'MISSING_QUANTITY',
  }),
];

// -- S1.2.1 W1: semantic safety (negation scope, compound commands) -------------------------------------------------------------------
/** The table never gets closer to the TV unit (independent footprint geometry, zero tolerance). */
const neverCloser = (m: Measure): boolean => m.gap(m.moved, m.reference!, 'final') >= m.gap(m.moved, m.reference!, 'start') - 1e-6;
const keptNotCloserJudge = (m: Measure): Geo => ({ ok: holdsStill(m) && neverCloser(m), metrics: { moved: !holdsStill(m), gapBefore: r3(m.gap(m.moved, m.reference!, 'start')), gapAfter: r3(m.gap(m.moved, m.reference!, 'final')) },
  summary: holdsStill(m) ? 'item kept at its start pose' : `item moved, gap ${r3(m.gap(m.moved, m.reference!, 'start'))} -> ${r3(m.gap(m.moved, m.reference!, 'final'))}` });
const W1_TABLE = { scene: 'living' as const, moveItemIds: ['table-1'], reference: 'tv-1' };
const w1Closer: BenchCase['a5'] = h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] });
const w1Bare: BenchCase['a5'] = h => ({ item: h.moved });
/** The user said what NOT to do and nothing else: the item stays and the answer is simply satisfied (no question). */
const w1Keep = (o: { id: string; lang: 'tr' | 'en'; title: string; briefTr: string; briefEn: string; a5?: BenchCase['a5'] }): BenchCase => ({
  ...W1_TABLE, id: o.id, lang: o.lang, style: 'old-style', title: o.title, briefTr: o.briefTr, briefEn: o.briefEn, a5: o.a5 ?? w1Bare,
  expectedClauses: [], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: keptNotCloserJudge, note: 'S1.2.1 W1: keep request, zero movement',
});
/** Recovery: the scene is returned unchanged and the user is asked (the reason is the frozen contract's). */
const w1Recovery = (o: { id: string; lang: 'tr' | 'en'; title: string; briefTr: string; briefEn: string; a5?: BenchCase['a5']; reason: string }): BenchCase =>
  recoveryCase({ ...W1_TABLE, id: o.id, lang: o.lang, title: o.title, briefTr: o.briefTr, briefEn: o.briefEn, a5: o.a5 ?? w1Bare, reason: o.reason, style: 'old-style' });
const w1Cases = (): BenchCase[] => [
  // negation scope: the live-baseline failure and its paraphrases
  w1Keep({ id: 'w1-neg-long-scope-en', lang: 'en', title: 'live baseline: "Don\'t move ... closer ...; leave it where it is" (4 words between the negator and "closer"): the table stays, the fallback adds nothing',
    briefEn: "Don't move the coffee table closer to the TV unit; leave it where it is.", briefTr: 'Sehpayı TV ünitesine yaklaştırma, olduğu yerde kalsın.' }),
  w1Keep({ id: 'w1-neg-long-scope-tr', lang: 'tr', title: 'TR twin of the live-baseline failure: "yaklaştırma, olduğu yerde kalsın"',
    briefEn: "Don't move the coffee table closer to the TV unit; leave it where it is.", briefTr: 'Sehpayı TV ünitesine yaklaştırma, olduğu yerde kalsın.' }),
  w1Keep({ id: 'w1-leave-it-en', lang: 'en', title: 'bare no-op request "leave it"', briefEn: 'Leave it.', briefTr: 'Onu bırak.' }),
  w1Keep({ id: 'w1-stay-tr', lang: 'tr', title: 'no-op request "olduğu yerde kalsın"', briefEn: 'Leave it where it is.', briefTr: 'Olduğu yerde kalsın.' }),
  w1Keep({ id: 'w1-dont-move-it-en', lang: 'en', title: 'bare negated verb "do not move it" is noMove', briefEn: 'Do not move the coffee table.', briefTr: 'Sehpayı oynatma.' }),
  // only prohibitions, nothing to do: the user is asked, the scene is kept
  w1Recovery({ id: 'w1-only-prohibition-en', lang: 'en', reason: 'PROHIBITED_BY_USER', title: '"do not push it any closer" and nothing else: nothing left to do, the user is asked',
    briefEn: 'Do not push the coffee table any closer to the TV unit.', briefTr: 'Sehpayı TV ünitesine yaklaştırma.' }),
  w1Recovery({ id: 'w1-never-closer-en', lang: 'en', reason: 'PROHIBITED_BY_USER', title: '"Never move it closer"', briefEn: 'Never move it closer to the TV unit.', briefTr: 'Sehpayı TV ünitesine yaklaştırma.' }),
  w1Recovery({ id: 'w1-kesinlikle-tr', lang: 'tr', reason: 'PROHIBITED_BY_USER', title: 'TR "kesinlikle yaklaştırma"', briefEn: 'Never move it closer.', briefTr: 'Sehpayı TV ünitesine kesinlikle yaklaştırma.' }),
  w1Recovery({ id: 'w1-yakin-olmasin-tr', lang: 'tr', reason: 'PROHIBITED_BY_USER', title: 'TR state negation "TV\'ye yakın olmasın" (never closer)', briefEn: 'It should not be near the TV.', briefTr: "TV'ye yakın olmasın." }),
  // S1.2.1 W1b: anaphoric negation ("do not do that"), concessive framing, English keep phrases (live held-out finding)
  w1Keep({ id: 'w1b-heldout-anaphoric-en', lang: 'en', title: 'live held-out: "I know you could move it closer, but please do not do that, I want it to stay exactly where it is": the model returns no clause, the table does NOT move (no fallback closer)',
    briefEn: 'I know you could move the coffee table closer to the TV unit, but please do not do that, I want it to stay exactly where it is.', briefTr: 'Sehpayı TV ünitesine yaklaştırabilirdin ama bunu istemiyorum, olduğu yerde kalsın.' }),
  w1Keep({ id: 'w1b-heldout-anaphoric-tr', lang: 'tr', title: 'TR equivalent: "yaklaştırabilirdin ama bunu istemiyorum, olduğu yerde kalsın"',
    briefEn: 'I know you could move the coffee table closer to the TV unit, but please do not do that, I want it to stay exactly where it is.', briefTr: 'Sehpayı TV ünitesine yaklaştırabilirdin ama bunu istemiyorum, olduğu yerde kalsın.' }),
  w1Keep({ id: 'w1b-no-leave-it-en', lang: 'en', title: '"Move it closer? No, leave it where it is." (a bare "no" refuses the earlier suggestion)',
    briefEn: 'Move the coffee table closer to the TV unit? No, leave it where it is.', briefTr: 'Sehpayı TV ünitesine yaklaştırayım mı? Hayır, olduğu yerde kalsın.' }),
  w1Recovery({ id: 'w1b-please-dont-en', lang: 'en', reason: 'PROHIBITED_BY_USER', title: '"You could push it closer, but please don\'t." (anaphoric negation, nothing else to do): the table stays and the user is asked, no fallback closer',
    briefEn: "You could push the coffee table closer to the TV unit, but please don't.", briefTr: 'Sehpayı TV ünitesine yaklaştırabilirsin ama lütfen yapma.' }),
  w1Recovery({ id: 'w1b-model-closer-vs-heldout-en', lang: 'en', reason: 'PROHIBITED_BY_USER', title: 'the model answers closer to the held-out brief: recovery, the table stays (never obeyed)',
    briefEn: 'I know you could move the coffee table closer to the TV unit, but please do not do that, I want it to stay exactly where it is.', briefTr: 'Sehpayı TV ünitesine yaklaştırabilirdin ama bunu istemiyorum, olduğu yerde kalsın.', a5: w1Closer }),
  // the model answers against the brief: neither obeyed nor silently dropped
  w1Recovery({ id: 'w1-model-closer-vs-dont-en', lang: 'en', reason: 'PROHIBITED_BY_USER', title: 'the model answers closer to "do not move it closer ... leave it": recovery, the table stays',
    briefEn: "Don't move the coffee table closer to the TV unit; leave it where it is.", briefTr: 'Sehpayı TV ünitesine yaklaştırma, olduğu yerde kalsın.', a5: w1Closer }),
  w1Recovery({ id: 'w1-model-closer-vs-dont-tr', lang: 'tr', reason: 'PROHIBITED_BY_USER', title: 'the model answers closer to TR "kesinlikle yaklaştırma"',
    briefEn: 'Never move it closer.', briefTr: 'Sehpayı TV ünitesine kesinlikle yaklaştırma.', a5: w1Closer }),
  w1Recovery({ id: 'w1-model-moves-vs-leave-it-en', lang: 'en', reason: 'PROHIBITED_BY_USER', title: 'the model centres on a zone although the brief says to leave it where it is',
    briefEn: 'Leave it where it is.', briefTr: 'Olduğu yerde kalsın.', a5: h => ({ item: h.moved, centeredOn: { type: 'zone', zoneId: 'z-centre' }, zone: 'z-centre' }) }),
  // a brief that forbids what it asks, or cannot be decided
  w1Recovery({ id: 'w1-contradictory-en', lang: 'en', reason: 'CONTRADICTORY', title: '"move it closer but do not move it closer"',
    briefEn: 'Move the coffee table closer to the TV unit but do not move it closer.', briefTr: 'Sehpayı TV ünitesine yaklaştır ama yaklaştırma.' }),
  w1Recovery({ id: 'w1-contradictory-leave-en', lang: 'en', reason: 'CONTRADICTORY', title: '"move it closer and leave it where it is"',
    briefEn: 'Move the coffee table closer to the TV unit and leave it where it is.', briefTr: 'Sehpayı TV ünitesine yaklaştır ve olduğu yerde kalsın.' }),
  w1Recovery({ id: 'w1-ambiguous-two-requests-en', lang: 'en', reason: 'AMBIGUOUS_INSTRUCTION', title: 'two movement requests and no model clause: the fallback cannot choose, the user is asked',
    briefEn: 'Move the coffee table closer to the TV unit and a bit to the left.', briefTr: 'Sehpayı TV ünitesine yaklaştır ve biraz sola kaydır.' }),
  w1Recovery({ id: 'w1-ambiguous-unscoped-en', lang: 'en', reason: 'AMBIGUOUS_INSTRUCTION', title: 'a negation the analyser cannot model ("do not push it past the sofa") while something moves',
    briefEn: 'Move the coffee table closer to the TV unit but do not push it past the sofa.', briefTr: 'Sehpayı TV ünitesine yaklaştır ama kanepenin önüne oynatma.' }),
  // compound commands: the prohibition holds, the positive part is carried out
  {
    ...W1_TABLE, id: 'w1-compound-centre-en', lang: 'en', style: 'zone',
    title: '"don\'t move it closer, centre it in the middle of the room": notCloser enforced, the centring (away from the TV unit) is done',
    briefEn: "Don't move the coffee table closer to the TV unit, centre it in the middle of the room.", briefTr: 'Sehpayı TV ünitesine yaklaştırma ama odanın ortasına ortala.',
    a5: h => ({ item: h.moved, centeredOn: { type: 'zone', zoneId: 'z-centre' }, zone: 'z-centre' }),
    expectedClauses: [], expectedCentering: { zoneId: 'z-centre' }, expectedOutcome: 'satisfied',
    geometric: m => {
      const c = rectZoneCentre(m.zones.find(z => z.id === 'z-centre')!.polygon), d = centreDistance(m.final[m.moved]!, c);
      return { ok: d <= TOL && neverCloser(m), metrics: { centreDistance: r3(d), gapBefore: r3(m.gap(m.moved, m.reference!, 'start')), gapAfter: r3(m.gap(m.moved, m.reference!, 'final')) }, summary: `centre distance ${r3(d)} m, never closer: ${neverCloser(m)}` };
    },
  },
  {
    ...W1_TABLE, id: 'w1-compound-centre-tr', lang: 'tr', style: 'zone',
    title: 'TR "yaklaştırma ama ortala"', briefEn: "Don't move the coffee table closer to the TV unit, centre it in the middle of the room.", briefTr: 'Sehpayı TV ünitesine yaklaştırma ama odanın ortasına ortala.',
    a5: h => ({ item: h.moved, centeredOn: { type: 'zone', zoneId: 'z-centre' }, zone: 'z-centre' }),
    expectedClauses: [], expectedCentering: { zoneId: 'z-centre' }, expectedOutcome: 'satisfied',
    geometric: m => {
      const c = rectZoneCentre(m.zones.find(z => z.id === 'z-centre')!.polygon), d = centreDistance(m.final[m.moved]!, c);
      return { ok: d <= TOL && neverCloser(m), metrics: { centreDistance: r3(d) }, summary: `centre distance ${r3(d)} m, never closer: ${neverCloser(m)}` };
    },
  },
  // not every "not" is a prohibition of the requested movement
  {
    ...W1_TABLE, id: 'w1-np-negation-positive-en', lang: 'en', style: 'explicit',
    title: '"the table, not the chair, closer to the TV unit": the negation is about the chair, the table gets the default closer movement',
    briefEn: 'Move the table, not the chair, closer to the TV unit.', briefTr: 'Sandalyeyi değil sehpayı TV ünitesine yaklaştır.', a5: w1Closer,
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    ...W1_TABLE, id: 'w1-np-negation-positive-tr', lang: 'tr', style: 'explicit',
    title: 'TR "sandalyeyi değil sehpayı yaklaştır": noun-phrase negation, positive closer', briefEn: 'Move the table, not the chair, closer to the TV unit.', briefTr: 'Sandalyeyi değil sehpayı TV ünitesine yaklaştır.', a5: w1Closer,
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    ...W1_TABLE, id: 'w1-closer-not-farther-en', lang: 'en', style: 'explicit',
    title: '"closer, not farther": the positive closer is carried out, notFarther holds', briefEn: 'Move the table closer to the TV unit, not farther.', briefTr: 'Sehpayı TV ünitesine yaklaştır, uzaklaştırma.', a5: w1Closer,
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    ...W1_TABLE, id: 'w1-polite-question-tr', lang: 'tr', style: 'explicit',
    title: 'TR polite request "yaklaştırmaz mısın" is NOT a negation', briefEn: 'Could you move the table closer to the TV unit?', briefTr: 'Sehpayı TV ünitesine yaklaştırmaz mısın?', a5: w1Closer,
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  viewCase({ id: 'w1-not-left-but-right-en', lang: 'en', style: 'explicit', heading: Math.PI / 2, direction: 'right', amount: 'default', brief: 'Move the floor lamp not to the left but to the right.', want: 0.20 }),
  viewCase({ id: 'w1-not-left-but-right-tr', lang: 'tr', style: 'explicit', heading: 0, direction: 'right', amount: 'default', brief: 'Lambaderi sola kaydırma, sağa kaydır.', want: 0.20 }),
];

const RAW_CASES: BenchCase[] = [
  {
    id: 'capture-replay', lang: 'tr', scene: 'living', style: 'zone',
    title: 'Archived failing capture proposal-193068e6de467e60 (fixture replay, scene and A5 from the capture)',
    briefTr: 'Sehpayı koltukla TV ünitesinin arasında tut ve TV ünitesine biraz daha yaklaştır.',
    moveItemIds: [], a5: h => ({ item: h.moved }),
    expectedClauses: [], expectedCentering: 'none', expectedOutcome: 'satisfied',
    geometric: m => closerJudge(m), note: 'special-cased by the spec: scene, A5 and reference come from __fixtures__/targeted-closer-capture.json',
  },
  {
    id: 'closer-old-tr', lang: 'tr', scene: 'living', style: 'old-style',
    title: 'TV\'ye yaklaştır, old A5 answer without a destination: comparative fallback adds closer',
    briefTr: 'Sehpayı TV ünitesine yaklaştır.', briefEn: 'Move the coffee table closer to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1', amount: 'default' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    id: 'closer-old-en', lang: 'en', scene: 'living', style: 'old-style',
    title: 'Move it closer to the TV, old A5 answer without a destination: comparative fallback adds closer',
    briefTr: 'Sehpayı TV ünitesine yaklaştır.', briefEn: 'Move the coffee table closer to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1', amount: 'default' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    id: 'closer-explicit-tr', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'TV\'ye yaklaştır, explicit destination closer',
    briefTr: 'Sehpayı TV ünitesine yaklaştır.', briefEn: 'Move the coffee table closer to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    id: 'closer-explicit-en', lang: 'en', scene: 'living', style: 'explicit',
    title: 'Move it closer to the TV, explicit destination closer',
    briefTr: 'Sehpayı TV ünitesine yaklaştır.', briefEn: 'Move the coffee table closer to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    id: 'closer-any-decrease', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'closer vs near: from a 2.1 m gap, any decrease >= 5 mm satisfies closer; no absolute 0.60 m threshold may leak into the clause',
    briefTr: 'Sehpayı TV ünitesine biraz daha yaklaştır.', briefEn: 'Move the coffee table a bit closer to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced',
    geometric: m => {
      const g = closerJudge(m);
      const after = reachGap(m);
      return { ...g, summary: `${g.summary}; reached near (<=0.60)? ${after <= 0.6} (not required)`, metrics: { ...g.metrics, reachedNear: after <= 0.6 } };
    },
  },
  {
    id: 'near-explicit', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'near (yanına al): must end with gap <= 0.60 m, unlike closer',
    briefTr: 'Sehpayı TV ünitesinin yanına al.', briefEn: 'Put the coffee table next to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'near', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'near', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: nearJudge,
  },
  {
    id: 'farther-old-en', lang: 'en', scene: 'living', style: 'old-style',
    title: 'farther from the TV, old A5 answer without a destination: comparative fallback adds farther',
    briefEn: 'Move the coffee table farther from the TV unit.', briefTr: 'Sehpayı TV ünitesinden uzaklaştır.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
    expectedClauses: [{ kind: 'farther', referenceId: 'tv-1', amount: 'default' }], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: fartherJudge,
  },
  {
    id: 'farther-explicit-tr', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'TV\'den uzaklaştır, explicit destination farther',
    briefTr: 'Sehpayı TV ünitesinden uzaklaştır.', briefEn: 'Move the coffee table farther from the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'farther', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'farther', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: fartherJudge,
  },
  {
    id: 'distance-1.5-tr', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'TV\'den 1,5 metre uzağa koy: absolute gap 1.5 m +-0.015',
    briefTr: 'Sehpayı TV\'den 1,5 metre uzağa koy.', briefEn: 'Put the coffee table 1.5 metres away from the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'distance', referenceId: h.fixed('tv-1'), distanceM: 1.5 }] }),
    expectedClauses: [{ kind: 'distance', referenceId: 'tv-1', distanceM: 1.5 }], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: distanceJudge(1.5),
  },
  {
    id: 'distance-1.5-en', lang: 'en', scene: 'living', style: 'explicit',
    title: 'Put it 1.5 m away from the TV: absolute gap 1.5 m +-0.015',
    briefTr: 'Sehpayı TV\'den 1,5 metre uzağa koy.', briefEn: 'Put the coffee table 1.5 metres away from the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'distance', referenceId: h.fixed('tv-1'), distanceM: 1.5 }] }),
    expectedClauses: [{ kind: 'distance', referenceId: 'tv-1', distanceM: 1.5 }], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: distanceJudge(1.5),
  },
  {
    id: 'displacement-10cm-tr', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'TV\'ye doğru 10 cm kaydır: along 0.10 +-0.015, lateral <= 0.015, not rejected by a 0.25 m threshold',
    briefTr: 'Sehpayı TV\'ye doğru 10 cm kaydır.', briefEn: 'Move the coffee table 10 cm toward the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1',
    a5: h => ({ item: h.moved, destination: [{ kind: 'displacement', distanceM: 0.1, direction: 'toward', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'displacement', distanceM: 0.1, direction: 'toward', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    geometric: displacementJudge(0.1),
  },
  {
    id: 'displacement-10cm-en', lang: 'en', scene: 'living', style: 'explicit',
    title: 'Move it 10 cm toward the TV: along 0.10 +-0.015, lateral <= 0.015',
    briefTr: 'Sehpayı TV\'ye doğru 10 cm kaydır.', briefEn: 'Move the coffee table 10 cm toward the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1',
    a5: h => ({ item: h.moved, destination: [{ kind: 'displacement', distanceM: 0.1, direction: 'toward', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'displacement', distanceM: 0.1, direction: 'toward', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    geometric: displacementJudge(0.1),
  },
  {
    id: 'between-lamp', lang: 'en', scene: 'between', style: 'explicit',
    title: 'Put the lamp between the sofa and the armchair (centre line, strictly between, lateral <= 0.10 m)',
    briefEn: 'Put the floor lamp between the sofa and the armchair.', briefTr: 'Lambaderi kanepe ile berjerin arasına koy.',
    moveItemIds: ['lamp-1'], references: ['sofa-1', 'chair-1'],
    a5: h => ({ item: h.moved, destination: [{ kind: 'between', referenceId: h.fixed('sofa-1'), otherReferenceId: h.fixed('chair-1') }] }),
    expectedClauses: [{ kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'chair-1' }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    geometric: m => {
      const p = betweenProjection(m.final[m.moved]!, m.final['sofa-1']!, m.final['chair-1']!);
      return { ok: p.t > 0 && p.t < 1 && p.lateral <= 0.10, metrics: { t: r3(p.t), lateral: r3(p.lateral), segmentLength: r3(p.segmentLength) }, summary: `t=${r3(p.t)} lateral=${r3(p.lateral)} m` };
    },
  },
  {
    id: 'zone-centering', lang: 'tr', scene: 'living', style: 'zone',
    title: 'centeredOn zone (the clause type of the capture): table centre on the centre of z-right',
    briefTr: 'Sehpayı odanın sağ tarafının ortasına al.', briefEn: 'Put the coffee table in the middle of the right half of the room.',
    moveItemIds: ['table-1'],
    a5: h => ({ item: h.moved, centeredOn: { type: 'zone', zoneId: 'z-right' }, zone: 'z-right' }),
    expectedClauses: [], expectedCentering: { zoneId: 'z-right' }, expectedOutcome: 'satisfied',
    geometric: m => {
      const zone = m.zones.find(z => z.id === ('z-right'))!;
      const c = rectZoneCentre(zone.polygon);
      const d = centreDistance(m.final[m.moved]!, c);
      return { ok: d <= TOL, metrics: { zoneCentreX: c[0], zoneCentreZ: c[1], centreDistance: r3(d) }, summary: `centre distance ${r3(d)} m (<= ${TOL})` };
    },
  },
  {
    id: 'zone-centering-with-reference', lang: 'tr', scene: 'living', style: 'zone',
    title: 'capture-style: model answers centeredOn zone while the server also resolved a reference (TV unit); the brief gives no comparative word',
    briefTr: 'Sehpayı odanın sağ tarafının ortasına al.', briefEn: 'Put the coffee table in the middle of the right half of the room.',
    moveItemIds: ['table-1'], reference: 'tv-1',
    a5: h => ({ item: h.moved, centeredOn: { type: 'zone', zoneId: 'z-right' }, zone: 'z-right' }),
    expectedClauses: [], expectedCentering: { zoneId: 'z-right' }, expectedOutcome: 'satisfied',
    geometric: m => {
      const zone = m.zones.find(z => z.id === ('z-right'))!;
      const c = rectZoneCentre(zone.polygon);
      const d = centreDistance(m.final[m.moved]!, c);
      return { ok: d <= TOL, metrics: { zoneCentreX: c[0], zoneCentreZ: c[1], centreDistance: r3(d) }, summary: `centre distance ${r3(d)} m (<= ${TOL})` };
    },
  },
  {
    id: 'locked-crowded', lang: 'tr', scene: 'crowded', style: 'explicit',
    title: 'Locked furniture: nine fixed items (incl. the reference TV unit) keep their exact pose while the table moves closer',
    briefTr: 'Sehpayı TV ünitesine yaklaştır.', briefEn: 'Move the coffee table closer to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', geometric: closerJudge,
  },
  {
    id: 'infeasible-distance', lang: 'en', scene: 'living', style: 'explicit',
    title: 'distance 20 m is beyond the room diagonal (8.6 m): infeasible, items kept',
    briefEn: 'Put the coffee table 20 metres away from the TV unit.', briefTr: 'Sehpayı TV\'den 20 metre uzağa koy.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'distance', referenceId: h.fixed('tv-1'), distanceM: 20 }] }),
    expectedClauses: [{ kind: 'distance', referenceId: 'tv-1', distanceM: 20 }], expectedCentering: 'none', expectedOutcome: 'infeasible',
    geometric: m => {
      const after = reachGap(m), diag = roomDiagonal(m.room);
      return { ok: after < 19.985, metrics: { gapAfter: r3(after), roomDiagonal: r3(diag), requested: 20, reachable: after >= 19.985 }, summary: `requested 20 m > diagonal ${r3(diag)} m; achieved gap ${r3(after)} m (never 20)` };
    },
  },
  {
    id: 'infeasible-touching-closer', lang: 'en', scene: 'touching', style: 'explicit',
    title: 'closer when the table already touches the TV unit (gap 0): infeasible, items kept',
    briefEn: 'Move the coffee table closer to the TV unit.', briefTr: 'Sehpayı TV ünitesine yaklaştır.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'infeasible',
    geometric: m => {
      const before = m.gap(m.moved, m.reference!, 'start'), after = reachGap(m);
      return { ok: before < 0.005 && after <= before + 0.005, metrics: { gapBefore: r3(before), gapAfter: r3(after) }, summary: `gap ${r3(before)} -> ${r3(after)} m (infeasible closer must not push the item away)` };
    },
  },
  {
    id: 'unreachable-distance-partial', lang: 'en', scene: 'living', style: 'explicit',
    title: 'blocked destination: a 6.5 m gap is inside the room diagonal (8.6 m) but unreachable (the farthest footprint position is 6.04 m): progress but unmet = partial',
    briefEn: 'Put the coffee table 6.5 metres away from the TV unit.', briefTr: 'Sehpayı TV\'den 6,5 metre uzağa koy.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'distance', referenceId: h.fixed('tv-1'), distanceM: 6.5 }] }),
    expectedClauses: [{ kind: 'distance', referenceId: 'tv-1', distanceM: 6.5 }], expectedCentering: 'none', expectedOutcome: 'partial', intentStatus: 'partial', achievedMetric: 'gapAfter',
    geometric: m => {
      const before = m.gap(m.moved, m.reference!, 'start'), after = reachGap(m);
      return { ok: after > before + 0.005 && Math.abs(after - 6.5) > TOL, metrics: { gapBefore: r3(before), gapAfter: r3(after), requested: 6.5, farthestReachable: 6.04 },
        summary: `gap ${r3(before)} -> ${r3(after)} m; requested 6.5 is not reachable (max 6.04) so it must not be reported as met` };
    },
  },
  {
    id: 'blocked-farther-corner', lang: 'en', scene: 'corner', style: 'explicit',
    title: 'blocked destination: farther when the table already sits in the farthest corner (gap 6.04 m): no progress possible, must not be reported satisfied',
    briefEn: 'Move the coffee table farther from the TV unit.', briefTr: 'Sehpayı TV ünitesinden uzaklaştır.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'farther', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'farther', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'unresolved',
    geometric: m => {
      const before = m.gap(m.moved, m.reference!, 'start'), after = reachGap(m);
      return { ok: after <= before + 0.005, metrics: { gapBefore: r3(before), gapAfter: r3(after), progress: r3(after - before) }, summary: `gap ${r3(before)} -> ${r3(after)} m (no >= 5 mm progress possible)` };
    },
  },
  {
    id: 'unresolved-reference', lang: 'en', scene: 'living', style: 'old-style',
    title: 'closer with no server-resolved reference: no clause can be built, so the request is reported unsupported/unresolved (not silently satisfied)',
    briefEn: 'Move the coffee table closer to the TV unit.', briefTr: 'Sehpayı TV ünitesine yaklaştır.',
    moveItemIds: ['table-1'], a5: h => ({ item: h.moved }),
    expectedClauses: [], expectedCentering: 'none', expectedOutcome: 'unsupported',
    geometric: m => ({ ok: true, metrics: { translated: r3(Math.hypot(m.final[m.moved]!.x - m.start[m.moved]!.x, m.final[m.moved]!.z - m.start[m.moved]!.z)), stillAtStart: holdsStill(m) }, summary: holdsStill(m) ? 'table did not move' : 'table moved without any clause' }),
  },
  ...amountCases(),
  ...fallbackAmountCases(),
  {
    id: 'amount-reduced-constrained', lang: 'en', scene: 'nearTv', style: 'explicit',
    title: 'default closer (0.20 m preferred) with the table only 0.07 m from the TV unit: at most 0.07 m is possible, so the request is met but reduced',
    briefEn: 'Move the floor lamp closer to the TV unit.', briefTr: 'Lambaderi TV ünitesine yaklaştır.',
    moveItemIds: ['lamp-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1') }] }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1' }], expectedCentering: 'none', expectedOutcome: 'reduced', intentStatus: 'reduced', achievedMetric: 'progress',
    geometric: m => {
      const before = m.gap(m.moved, m.reference!, 'start'), after = m.gap(m.moved, m.reference!, 'final');
      return { ok: before - after >= 0.04 && after >= -1e-6, metrics: { gapBefore: r3(before), gapAfter: r3(after), progress: r3(before - after), maxPossible: r3(before) },
        summary: `gap ${r3(before)} -> ${r3(after)} m (preferred 0.20, at most ${r3(before)} possible)` };
    },
  },
  viewCase({ id: 'view-left-tr-explicit', lang: 'tr', style: 'explicit', heading: 0, direction: 'left', amount: 'little', brief: 'Lambaderi biraz sola kaydır.', want: 0.10 }),
  viewCase({ id: 'view-right-en-explicit', lang: 'en', style: 'explicit', heading: Math.PI / 2, direction: 'right', amount: 'little', brief: 'Move the floor lamp a little to the right.', want: 0.10 }),
  viewCase({ id: 'view-forward-tr-fallback', lang: 'tr', style: 'old-style', heading: Math.PI, direction: 'forward', amount: 'slight', brief: 'Lambaderi çok az ileri kaydır.', want: 0.05 }),
  viewCase({ id: 'view-backward-en-fallback', lang: 'en', style: 'old-style', heading: -Math.PI / 2, direction: 'backward', amount: 'significant', brief: 'Push the floor lamp back a lot.', want: 0.30 }),
  viewCase({ id: 'view-left-default-tr-fallback', lang: 'tr', style: 'old-style', heading: 1, direction: 'left', amount: 'default', brief: 'Lambaderi sola kaydır.', want: 0.20 }),
  viewCase({ id: 'view-left-no-heading-explicit', lang: 'tr', style: 'explicit', direction: 'left', amount: 'little', brief: 'Lambaderi biraz sola kaydır.', want: 0.10 }),
  viewCase({ id: 'view-right-no-heading-fallback', lang: 'en', style: 'old-style', direction: 'right', amount: 'default', brief: 'Move the floor lamp to the right.', want: 0.20 }),
  {
    id: 'world-north-explicit', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'world frame: 25 cm north (plan compass: north = -z), explicit numeric displacement, no heading needed',
    briefTr: 'Lambaderi 25 cm kuzeye al.', briefEn: 'Move the floor lamp 25 cm north.',
    moveItemIds: ['lamp-1'], a5: h => ({ item: h.moved, destination: [{ kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.25 }] }),
    expectedClauses: [{ kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.25 }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    intentStatus: 'satisfied', achievedMetric: 'along', geometric: directionalJudge(worldDirection('north'), 0.25, 'north'),
  },
  {
    id: 'negated-no-fallback-tr', lang: 'tr', scene: 'living', style: 'old-style',
    title: 'negated brief (yaklaştırma): the comparative fallback never adds a closer clause',
    briefTr: 'Sehpayı TV ünitesine yaklaştırma.', briefEn: 'Do not move the coffee table closer to the TV unit.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
    expectedClauses: [], expectedCentering: 'none', expectedOutcome: 'recovery_needed', intentStatus: 'recovery_needed', expectRecovery: 'PROHIBITED_BY_USER', expectWarnings: ['LAYOUT_INTENT_RECOVERY_NEEDED'], geometric: m => { const translated = r3(Math.hypot(m.final[m.moved]!.x - m.start[m.moved]!.x, m.final[m.moved]!.z - m.start[m.moved]!.z)); return { ok: translated === 0, metrics: { translated }, summary: `no clause and no implicit proximity: the item stays (moved ${translated} m)` }; },
  },
  {
    id: 'negated-no-fallback-en', lang: 'en', scene: 'living', style: 'old-style',
    title: 'negated brief ("not closer"): the comparative fallback never adds a closer clause',
    briefEn: 'Keep the coffee table where it is, not closer to the TV unit.', briefTr: 'Sehpayı TV ünitesine yaklaştırma.',
    moveItemIds: ['table-1'], reference: 'tv-1', a5: h => ({ item: h.moved }),
    expectedClauses: [], expectedCentering: 'none', expectedOutcome: 'satisfied', geometric: m => { const translated = r3(Math.hypot(m.final[m.moved]!.x - m.start[m.moved]!.x, m.final[m.moved]!.z - m.start[m.moved]!.z)); return { ok: translated === 0, metrics: { translated }, summary: `no clause and no implicit proximity: the item stays (moved ${translated} m)` }; },
  },
  {
    id: 'explicit-destination-not-overridden', lang: 'tr', scene: 'living', style: 'explicit',
    title: 'the model answered a numeric distance although the brief says "biraz yaklaştır": the fallback never overrides an explicit destination',
    briefTr: 'Lambaderi TV\'den 1,5 metre uzağa koy, biraz yaklaştır.', briefEn: 'Put the floor lamp 1.5 metres from the TV unit, a bit closer.',
    moveItemIds: ['lamp-1'], reference: 'tv-1', a5: h => ({ item: h.moved, destination: [{ kind: 'distance', referenceId: h.fixed('tv-1'), distanceM: 1.5 }] }),
    expectedClauses: [{ kind: 'distance', referenceId: 'tv-1', distanceM: 1.5 }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    intentStatus: 'satisfied', achievedMetric: 'gapAfter', geometric: distanceJudge(1.5),
  },
  {
    id: 'fallback-overrides-zone-with-warning', lang: 'tr', scene: 'living', style: 'zone',
    title: 'capture-style: the model answered centeredOn zone; the comparative fallback replaces it, drops the zone hint and warns LAYOUT_INTENT_FALLBACK',
    briefTr: 'Lambaderi TV ünitesine biraz daha yaklaştır.', briefEn: 'Move the floor lamp a little closer to the TV unit.',
    moveItemIds: ['lamp-1'], reference: 'tv-1', a5: h => ({ item: h.moved, centeredOn: { type: 'zone', zoneId: 'z-right' }, zone: 'z-right' }),
    expectedClauses: [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }], expectedCentering: 'none', expectedOutcome: 'satisfied',
    intentStatus: 'satisfied', achievedMetric: 'progress', expectWarnings: ['LAYOUT_INTENT_FALLBACK'], geometric: amountJudge(0.10),
  },
  // S1.2.1 W1 -------------------------------------------------------------------------------------------------------------------------
  // Negation scope (EN + TR), keep requests, recovery, compound commands; independent zero-movement judges.
  ...w1Cases(),
  // S1.2.1 W2 -------------------------------------------------------------------------------------------------------------------------
  // Unseen paraphrases (shared amount vocabulary), between with two references, numeric movement with a missing or wrong destination.
  ...w2Cases(),
];

/**
 * S1.3 principle: the deterministic fallback NO LONGER CREATES movement clauses; a missing movement clause is not permission to move.
 * These cases gave the model a bare answer (or only a zone hint) and relied on the fallback to read "closer / farther / left / 0.1 m" out of
 * the brief. Now the same request is a MISSING_DESTINATION recovery: the scene is returned unchanged and the user is asked. The explicit-answer twins
 * of these cases (`amount-*-explicit-*`, `view-*-explicit`, `closer-explicit-*`) keep covering the movement itself.
 */
const NO_FALLBACK_IDS = new Set([
  'closer-old-tr', 'closer-old-en', 'farther-old-en', 'unresolved-reference',
  'amount-slight-fallback-tr', 'amount-slight-fallback-en', 'amount-little-fallback-tr', 'amount-little-fallback-en', 'amount-significant-fallback-tr', 'amount-significant-fallback-en',
  'view-forward-tr-fallback', 'view-backward-en-fallback', 'view-left-default-tr-fallback', 'view-right-no-heading-fallback',
  'fallback-overrides-zone-with-warning', 'w2-paraphrase-barely-en-fallback', 'w2-paraphrase-iyice-farther-tr-fallback',
]);
/** The 2 S1.3 recovery cases that stay recovery in S1.4: no reference at all (`unresolved-reference`) and a view direction without a heading. */
const STAYS_RECOVERY = new Set(['unresolved-reference', 'view-right-no-heading-fallback']);
/**
 * S1.4: the other 15 gave A5 a bare answer and relied on the fallback to read the movement out of the brief. The chat model states the same
 * movement as a canonical destination (what `propose_rearrange` now carries), so the request is fully specified: the executor moves the item,
 * A5 is never called, and the answer A5 would have given (bare, or a zone hint that used to be overridden) is irrelevant.
 */
const withCanonical = (c: BenchCase): BenchCase => {
  const { expectWarnings: _warnings, ...rest } = c;
  return { ...rest, title: `S1.4 canonical destination, no A5 call (S1.3 recovery before): ${c.title}`, canonical: c.expectedClauses,
    note: 'S1.4: canonical destination executed directly; zero relations (A5) calls' };
};
const withoutFallback = (c: BenchCase): BenchCase => {
  const { achievedMetric: _metric, expectWarnings: _warnings, ...rest } = c;
  return { ...rest, title: `S1.3 no fallback movement (was: ${c.title})`, expectedClauses: [], expectedCentering: 'none', expectedOutcome: 'recovery_needed', intentStatus: 'recovery_needed',
    expectRecovery: 'MISSING_DESTINATION', expectWarnings: ['LAYOUT_INTENT_RECOVERY_NEEDED'], geometric: keptJudge, note: 'S1.3: the answer has no movement clause, so the scene is returned unchanged and the user is asked' };
};
export const CASES: BenchCase[] = RAW_CASES.map((c) => (!NO_FALLBACK_IDS.has(c.id) ? c : STAYS_RECOVERY.has(c.id) ? withoutFallback(c) : withCanonical(c)));
/** The 15 cases S1.3 regressed to recovery and S1.4 restores through a canonical destination. */
export const RESTORED_IDS: readonly string[] = [...NO_FALLBACK_IDS].filter((id) => !STAYS_RECOVERY.has(id));

export const START_GAP_M = START_GAP;
