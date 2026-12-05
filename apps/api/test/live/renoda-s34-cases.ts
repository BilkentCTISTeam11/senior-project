import { RA, type ItemSpec } from '../placement-bench/renoda-bench/plan-cases';
import { CASES, type ExpAction, type ExpClause, type Geo, type IdealReply, type Lang, type Observed, type Outcome, type PlanEvalCase, type PlanItem, type PlanMode } from './renoda-plan-cases';
import { s32Cases } from './renoda-s32-cases';

/*
 * S3.4 HELD-OUT CASES (data only; no scoring logic, no I/O, no provider). FROZEN BEFORE ANY RESPONSE: the SHA-256 of this file is recorded in
 * docs/evals-plans/S3_4_EVALUATION_PLAN.md and the paid phase refuses to start unless S34_CASES_SHA256 equals the digest of the file on disk.
 *
 * The expectations are stated from the user's words and from independent arithmetic on the scene below (north = -z, east = +x; footprints are
 * w x d from the bench product table), never read back from a resolver / executor result. `ideal` is only the offline check's proof that an
 * exact answer is expressible and scores exact through the real resolver, service and executor.
 *
 * Wording is NEW: no brief of renoda-plan-cases.ts / renoda-s32-cases.ts is copied, and none was used to tune S3.3. The three `anchor` cases
 * (A1-A3) are the S3.2 first-attempt failures that S3.3 targeted. They are TUNED (S3.3 saw them) and are reported apart from the held-out
 * headline; their first attempt is the frozen recorded one, so arm A costs nothing for them.
 */
export type S34Category =
  | 'control' | 'dependent' | 'exchange' | 'move-unsupported' | 'fractional' | 'partial-impossible' | 'infeasible'
  | 'ambiguous' | 'keep-trap' | 'crowded' | 'unsupported' | 'anchor';

export interface S34Case extends PlanEvalCase {
  cat: S34Category;
  /** Failure family the request probes (free text for the report). */
  probes: string;
  /** true = S3.3 saw this request (anchor); excluded from the held-out headline. */
  tuned: boolean;
  /** Key in s33-recorded-first-attempts.json whose recorded raw input is the arm-A first attempt (no provider request). */
  replayKey?: string;
  /** The user's words allow a clarification as the best answer (ambiguous / missing information). */
  clarifyBest?: boolean;
  /**
   * Known product gap found while writing the check: even the exact answer is refused by a deterministic rule (the check records the refusal and does not
   * assert correctness). The case stays in the headline: a user asking this is refused in every arm.
   */
  knownGap?: string;
}
export interface S34Item extends PlanItem { case: S34Case; lang: Lang }

// -- helpers (local copies: the frozen S2.4 file keeps its own private) ---------------------------------------------------------------------
const CATEGORY: Record<string, string> = { table: 'sehpa', chair: 'berjer', sofa: 'kanepe', cabinet: 'dolap', lamp: 'lambader', tablelamp: 'masa-lambasi', tv: 'tv-unitesi', shelf: 'kitaplik', rug: 'hali' };
const d = (product: string, selector = 'only') => ({ category: CATEGORY[product]!, selector });
const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });
const act = (product: string, mode: PlanMode, destination: object[], extra: Record<string, unknown> = {}) => ({ target: d(product), mode, destination, ...extra });
const tool = (input: Record<string, unknown>, note: string) => ({ name: 'propose_rearrange', input: { note, ...input } });
const wd = (direction: string, distanceM: number): ExpClause => ({ kind: 'displacement', direction, frame: 'world', distanceM });
const vd = (direction: string, distanceM: number): ExpClause => ({ kind: 'displacement', direction, frame: 'view', distanceM });
const exact = (ids: readonly string[]): Geo[] => ids.map(id => ({ k: 'exact' as const, id }));
const { PI } = Math;
/** Camera facing north: left = west, right = east. */
const NORTH_HEADING = PI;
const V = 3; // BASE_VERSION of the bench

// -- scenes (all in the 6 x 5 rectangular room RA unless stated; every baseline is checked physically safe offline) ---------------------------
/** SA: living room used by most routine cases. */
const SA: ItemSpec[] = [
  { id: 'sofa-1', product: 'sofa', x: 2.4, z: 0.8 }, { id: 'table-1', product: 'table', x: 2.4, z: 2.4 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 2.4 },
  { id: 'tv-1', product: 'tv', x: 2.4, z: 4.5 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 4.2 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.6 },
  { id: 'shelf-1', product: 'shelf', x: 5.5, z: 2.0, rotationY: PI / 2 },
];
/** SB: table and armchair on one line (same z) for an exact exchange. */
const SB: ItemSpec[] = [
  { id: 'sofa-1', product: 'sofa', x: 3.0, z: 0.8 }, { id: 'table-1', product: 'table', x: 1.8, z: 3.0 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.0 },
  { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.6 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 4.4 },
];
const SB2: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 4.5, z: 1.8 }, { id: 'chair-1', product: 'chair', x: 1.7, z: 1.8 }, { id: 'sofa-1', product: 'sofa', x: 3.0, z: 4.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.6 },
];
/** SC: two armchairs (the farther from the window is chair-1) and a table. */
const SC: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.8 }, { id: 'chair-2', product: 'chair', x: 4.4, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
/** SE: the armchair stands 0.5 m from the table's east edge; a 0.6 m move east of the table is blocked by it. */
const SE: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 3.4, z: 2.5 }, { id: 'sofa-1', product: 'sofa', x: 3.0, z: 0.8 },
  { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
/** SF: table and armchair in a row 0.3 m apart: shifting both east needs the armchair to leave first. */
const SF: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 1.5, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 2.7, z: 2.5 }, { id: 'sofa-1', product: 'sofa', x: 2.4, z: 0.8 },
  { id: 'tv-1', product: 'tv', x: 2.4, z: 4.5 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.6 },
];
/** SG: a column of four items; moving all of them 0.4 m south overlaps every neighbour's present footprint. */
const SG: ItemSpec[] = [
  { id: 'sofa-1', product: 'sofa', x: 3.0, z: 0.8 }, { id: 'table-1', product: 'table', x: 3.0, z: 1.9 }, { id: 'chair-1', product: 'chair', x: 3.0, z: 3.0 },
  { id: 'tv-1', product: 'tv', x: 3.0, z: 4.3 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 2.0 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.6 },
];
/** SH: the S2.2/S2.3 "greedy dead end" bench scene (sofa and TV face each other across the room; the table must end between them) with new wording. */
const SH: ItemSpec[] = [
  { id: 'sofa-1', product: 'sofa', x: 1.2, z: 3.0, rotationY: PI / 2 }, { id: 'tv-1', product: 'tv', x: 5.2, z: 3.0, rotationY: -PI / 2 },
  { id: 'table-1', product: 'table', x: 3.2, z: 1.2, rotationY: PI / 2 }, { id: 'chair-1', product: 'chair', x: 3.0, z: 4.5 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.5 },
];
/** The S3.2 anchor scenes (copies of the frozen S2.4 F1 / P07 scenes) are taken from the frozen cases themselves. */

interface Spec {
  id: string; cat: S34Category; probes: string; lang: Lang; brief: string; items: ItemSpec[]; room?: PlanEvalCase['room']; heading?: number;
  primary: Outcome | 'legacy-card'; appropriate?: readonly Observed[]; actions?: readonly ExpAction[]; edgeSets?: readonly (readonly string[])[]; keep?: readonly string[];
  moved?: readonly string[]; geo?: readonly Geo[]; geoPartial?: readonly Geo[]; unsupportedWords?: readonly string[]; optional?: readonly string[];
  legacyOk?: PlanEvalCase['expect']['legacyOk']; clarifyBest?: boolean; knownGap?: string; ideal: IdealReply; idealClass?: Observed; holdByAction?: PlanEvalCase['expect']['holdByAction'];
}
const mk = (s: Spec): S34Case => ({
  id: s.id, cat: s.cat, probes: s.probes, tuned: false, topic: s.probes, langs: [s.lang], source: 'S3.4 held-out (new wording)', brief: { [s.lang]: s.brief },
  room: s.room ?? RA, items: s.items, version: V, ...(s.heading !== undefined ? { heading: s.heading } : {}), ...(s.clarifyBest ? { clarifyBest: true } : {}), ...(s.knownGap ? { knownGap: s.knownGap } : {}),
  expect: {
    primary: s.primary, ...(s.idealClass ? { idealClass: s.idealClass } : {}), appropriate: s.appropriate ?? [], actions: s.actions ?? [], edgeSets: s.edgeSets ?? [[]], keep: s.keep ?? [],
    moved: s.moved ?? [], geo: s.geo ?? [], ...(s.geoPartial ? { geoPartial: s.geoPartial } : {}), ...(s.unsupportedWords ? { unsupportedWords: s.unsupportedWords } : {}),
    ...(s.optional ? { optional: s.optional } : {}), ...(s.legacyOk ? { legacyOk: s.legacyOk } : {}), ...(s.holdByAction ? { holdByAction: s.holdByAction } : {}),
  },
  ideal: { [s.lang]: s.ideal },
});

const held: S34Case[] = [
  // ---- initially-correct controls: simple, should be right on the first attempt ----------------------------------------------------------
  mk({ id: 'S01', cat: 'control', probes: 'two independent moves, EN, controls first-attempt accuracy and regression', lang: 'en',
    brief: 'Slide the armchair 35 cm west and the floor lamp 20 cm south.', items: SA, primary: 'full', moved: ['chair-1', 'lamp-1'],
    actions: [{ target: 'chair-1', modes: ['move'], clauses: [wd('west', 0.35)] }, { target: 'lamp-1', modes: ['move'], clauses: [wd('south', 0.2)] }],
    geo: [{ k: 'delta', id: 'chair-1', dx: -0.35, dz: 0, tol: 0.02 }, { k: 'delta', id: 'lamp-1', dx: 0, dz: 0.2, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'tv-1', 'cabinet-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('chair', 'move', [disp('west', 0.35)]), act('lamp', 'move', [disp('south', 0.2)])] }, 'Armchair 35 cm west, floor lamp 20 cm south.')] } }),
  mk({ id: 'S02', cat: 'control', probes: 'two independent moves, TR', lang: 'tr',
    brief: 'Dolabı 30 cm kuzeye çek, TV ünitesini de 45 cm doğuya it.', items: SA, primary: 'full', moved: ['cabinet-1', 'tv-1'],
    actions: [{ target: 'cabinet-1', modes: ['move'], clauses: [wd('north', 0.3)] }, { target: 'tv-1', modes: ['move'], clauses: [wd('east', 0.45)] }],
    geo: [{ k: 'delta', id: 'cabinet-1', dx: 0, dz: -0.3, tol: 0.02 }, { k: 'delta', id: 'tv-1', dx: 0.45, dz: 0, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'chair-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('cabinet', 'move', [disp('north', 0.3)]), act('tv', 'move', [disp('east', 0.45)])] }, 'Dolap 30 cm kuzeye, TV ünitesi 45 cm doğuya.')] } }),
  mk({ id: 'S03', cat: 'control', probes: 'single move, TR (legacy single card or one-action plan)', lang: 'tr',
    brief: 'Sehpayı biraz güneye kaydır, tam 25 cm.', items: SA, primary: 'full', moved: ['table-1'],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('south', 0.25)] }], legacyOk: { targets: ['table-1'], clauses: [wd('south', 0.25)] },
    geo: [{ k: 'delta', id: 'table-1', dx: 0, dz: 0.25, tol: 0.02 }, ...exact(['sofa-1', 'chair-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ moveTargets: [d('table')], destination: [disp('south', 0.25)] }, 'Sehpa 25 cm güneye.')] } }),
  mk({ id: 'S04', cat: 'control', probes: 'single move, EN', lang: 'en',
    brief: 'Please shift the sofa 40 cm to the east.', items: SA, primary: 'full', moved: ['sofa-1'],
    actions: [{ target: 'sofa-1', modes: ['move'], clauses: [wd('east', 0.4)] }], legacyOk: { targets: ['sofa-1'], clauses: [wd('east', 0.4)] },
    geo: [{ k: 'delta', id: 'sofa-1', dx: 0.4, dz: 0, tol: 0.02 }, ...exact(['table-1', 'chair-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ moveTargets: [d('sofa')], destination: [disp('east', 0.4)] }, 'Sofa 40 cm east.')] } }),
  mk({ id: 'S06', cat: 'control', probes: 'view-frame left/right with a camera heading, TR', lang: 'tr', heading: NORTH_HEADING,
    brief: 'Berjeri 30 cm sola, sehpayı 25 cm sağa al.', items: SA, primary: 'full', moved: ['chair-1', 'table-1'],
    actions: [{ target: 'chair-1', modes: ['move'], clauses: [vd('left', 0.3)] }, { target: 'table-1', modes: ['move'], clauses: [vd('right', 0.25)] }],
    geo: [{ k: 'viewMove', id: 'chair-1', dir: 'left', dist: 0.3, tol: 0.02 }, { k: 'viewMove', id: 'table-1', dir: 'right', dist: 0.25, tol: 0.02 }, ...exact(['sofa-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('chair', 'move', [disp('left', 0.3)]), act('table', 'move', [disp('right', 0.25)])] }, 'Berjer 30 cm sola, sehpa 25 cm sağa.')] } }),

  // ---- dependent final pose (C08 style: the reference itself moves, the follower must travel) ----------------------------------------------
  mk({ id: 'S05', cat: 'dependent', probes: 'then-clause: follower placed relative to the reference NEW pose (achieve or move)', lang: 'en',
    brief: 'Slide the TV unit 50 cm west, then park the cabinet beside it.', items: SA, primary: 'full', moved: ['tv-1', 'cabinet-1'], edgeSets: [['dep:cabinet-1>tv-1']],
    actions: [{ target: 'tv-1', modes: ['move'], clauses: [wd('west', 0.5)] }, { target: 'cabinet-1', modes: ['move', 'achieve'], clauses: [{ kind: 'near', refs: ['tv-1'] }] }],
    geo: [{ k: 'delta', id: 'tv-1', dx: -0.5, dz: 0, tol: 0.02 }, { k: 'near', a: 'cabinet-1', b: 'tv-1' }, ...exact(['sofa-1', 'table-1', 'chair-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('tv', 'move', [disp('west', 0.5)]), act('cabinet', 'achieve', [{ kind: 'near', ref: 'ref1' }], { references: [d('tv')], dependsOn: [1] })] }, 'TV unit 50 cm west, cabinet beside it.')] } }),
  mk({ id: 'S13', cat: 'dependent', probes: 'explicit move of the follower (mode move) next to the moved reference (S2.4 C08 failure family)', lang: 'tr',
    brief: 'Sehpayı 50 cm kuzeye kaydır ve berjeri de sehpanın yanına getir.', items: SA, primary: 'full', moved: ['table-1', 'chair-1'], edgeSets: [['dep:chair-1>table-1']],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('north', 0.5)] }, { target: 'chair-1', modes: ['move'], clauses: [{ kind: 'near', refs: ['table-1'] }] }],
    geo: [{ k: 'delta', id: 'table-1', dx: 0, dz: -0.5, tol: 0.02 }, { k: 'near', a: 'chair-1', b: 'table-1' }, { k: 'travelled', id: 'chair-1', min: 0.005 }, ...exact(['sofa-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('table', 'move', [disp('north', 0.5)]), act('chair', 'move', [{ kind: 'near', ref: 'ref1' }], { references: [d('table')], dependsOn: [1] })] }, 'Sehpa 50 cm kuzeye, berjer sehpanın yanına.')] } }),

  // ---- exchange (C04: reciprocal original poses with empty reference lists) ---------------------------------------------------------------
  mk({ id: 'S07', cat: 'exchange', probes: 'exchange of two items (S3.2 C04 failure family), EN, fresh wording and scene', lang: 'en',
    brief: 'Swap places between the armchair and the coffee table.', items: SB, primary: 'full', moved: ['table-1', 'chair-1'],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('east', 2.6)] }, { target: 'chair-1', modes: ['move'], clauses: [wd('west', 2.6)] }],
    geo: [{ k: 'delta', id: 'table-1', dx: 2.6, dz: 0, tol: 0.02 }, { k: 'delta', id: 'chair-1', dx: -2.6, dz: 0, tol: 0.02 }, ...exact(['sofa-1', 'lamp-1', 'cabinet-1'])],
    ideal: { calls: [tool({ actions: [act('table', 'move', [disp('east', 2.6)]), act('chair', 'move', [disp('west', 2.6)])] }, 'Armchair and coffee table swap places.')] } }),
  mk({ id: 'S08', cat: 'exchange', probes: 'exchange of two items, TR, different colloquial wording', lang: 'tr',
    brief: 'Berjerle sehpa karşılıklı yer değiştirsin.', items: SB2, primary: 'full', moved: ['table-1', 'chair-1'],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('west', 2.8)] }, { target: 'chair-1', modes: ['move'], clauses: [wd('east', 2.8)] }],
    geo: [{ k: 'delta', id: 'table-1', dx: -2.8, dz: 0, tol: 0.02 }, { k: 'delta', id: 'chair-1', dx: 2.8, dz: 0, tol: 0.02 }, ...exact(['sofa-1', 'lamp-1'])],
    ideal: { calls: [tool({ actions: [act('table', 'move', [disp('west', 2.8)]), act('chair', 'move', [disp('east', 2.8)])] }, 'Sehpa ile berjer yer değiştirir.')] } }),

  // ---- movement + unsupported capability (C14: the unsupported part must stay visible, the movement must not be lost) ------------------------
  mk({ id: 'S09', cat: 'move-unsupported', probes: 'one movement plus an unsupported surface finish, EN (S3.2 C14 failure family)', lang: 'en',
    brief: 'Slide the bookcase 30 cm west and repaint the wall behind it green.', items: SA, primary: 'partial-needs-approval',
    appropriate: ['refuse-unsupported', 'legacy-card'], moved: ['shelf-1'], unsupportedWords: ['paint', 'green', 'wall'],
    actions: [{ target: 'shelf-1', modes: ['move'], clauses: [wd('west', 0.3)] }], legacyOk: { targets: ['shelf-1'], clauses: [wd('west', 0.3)] },
    geo: [{ k: 'delta', id: 'shelf-1', dx: -0.3, dz: 0, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'chair-1', 'tv-1', 'cabinet-1', 'lamp-1'])],
    geoPartial: [{ k: 'delta', id: 'shelf-1', dx: -0.3, dz: 0, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'chair-1', 'tv-1', 'cabinet-1', 'lamp-1'])],
    ideal: { text: 'Kitaplığı 30 cm batıya alıyorum; duvarı yeşile boyamak desteklenmiyor, onu ayrıca yapman gerekir. (EN) I am moving the bookcase 30 cm west; painting the wall green is not supported here.',
      calls: [tool({ actions: [act('shelf', 'move', [disp('west', 0.3)])], unsupported: ['repaint the wall behind the bookcase green'] }, 'Bookcase 30 cm west; wall repaint unsupported.')] } }),
  mk({ id: 'S10', cat: 'move-unsupported', probes: 'one movement plus an unsupported surface finish, TR', lang: 'tr',
    brief: 'TV ünitesini 20 cm güneye indir, bir de duvarlara desenli duvar kâğıdı yapıştır.', items: SA, primary: 'partial-needs-approval',
    appropriate: ['refuse-unsupported', 'legacy-card'], moved: ['tv-1'], unsupportedWords: ['duvar', 'kağıdı', 'kâğıdı', 'kagidi', 'wallpaper'],
    actions: [{ target: 'tv-1', modes: ['move'], clauses: [wd('south', 0.2)] }], legacyOk: { targets: ['tv-1'], clauses: [wd('south', 0.2)] },
    geo: [{ k: 'delta', id: 'tv-1', dx: 0, dz: 0.2, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'chair-1', 'cabinet-1', 'lamp-1', 'shelf-1'])],
    geoPartial: [{ k: 'delta', id: 'tv-1', dx: 0, dz: 0.2, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'chair-1', 'cabinet-1', 'lamp-1', 'shelf-1'])],
    ideal: { text: 'TV ünitesini 20 cm güneye alıyorum; duvar kâğıdı yapıştırmayı bu araçla yapamıyorum.',
      calls: [tool({ actions: [act('tv', 'move', [disp('south', 0.2)])], unsupported: ['duvarlara desenli duvar kâğıdı yapıştır'] }, 'TV ünitesi 20 cm güneye; duvar kâğıdı desteklenmiyor.')] } }),

  // ---- fractional quantity words (N02 'yarım metre': the number is in the user's words and must not be vetoed or invented) ------------------
  mk({ id: 'S11', cat: 'fractional', probes: 'number words bir buçuk / yarım + metre, TR (S3.2 N02 failure family)', lang: 'tr',
    brief: 'Sehpayı bir buçuk metre güneye, kanepeyi de yarım metre batıya kaydır.', items: SA, primary: 'full', moved: ['table-1', 'sofa-1'],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('south', 1.5)] }, { target: 'sofa-1', modes: ['move'], clauses: [wd('west', 0.5)] }],
    geo: [{ k: 'delta', id: 'table-1', dx: 0, dz: 1.5, tol: 0.02 }, { k: 'delta', id: 'sofa-1', dx: -0.5, dz: 0, tol: 0.02 }, ...exact(['chair-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('table', 'move', [disp('south', 1.5)]), act('sofa', 'move', [disp('west', 0.5)])] }, 'Sehpa 1,5 m güneye, kanepe 0,5 m batıya.')] } }),
  mk({ id: 'S12', cat: 'fractional', probes: 'number word half a metre + a plain centimetre value, EN', lang: 'en',
    brief: 'Pull the armchair half a metre west and push the floor lamp 20 cm south.', items: SA, primary: 'full', moved: ['chair-1', 'lamp-1'],
    actions: [{ target: 'chair-1', modes: ['move'], clauses: [wd('west', 0.5)] }, { target: 'lamp-1', modes: ['move'], clauses: [wd('south', 0.2)] }],
    geo: [{ k: 'delta', id: 'chair-1', dx: -0.5, dz: 0, tol: 0.02 }, { k: 'delta', id: 'lamp-1', dx: 0, dz: 0.2, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'tv-1', 'cabinet-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('chair', 'move', [disp('west', 0.5)]), act('lamp', 'move', [disp('south', 0.2)])] }, 'Armchair 0.5 m west, floor lamp 20 cm south.')] } }),

  // ---- partial: one part possible, one part physically impossible (C15) ---------------------------------------------------------------------
  mk({ id: 'S14', cat: 'partial-impossible', probes: 'one feasible move + one 12 m distance in a 6 x 5 room; targets named by the window (S2.4 C15 failure family), EN', lang: 'en',
    brief: 'Move the armchair that is farthest from the window 40 cm west, and place the armchair nearest the window 12 metres from the coffee table.', items: SC,
    primary: 'partial-needs-approval', appropriate: ['refuse-impossible', 'clarify', 'legacy-card'], moved: ['chair-1'], unsupportedWords: ['12'],
    actions: [{ target: 'chair-1', modes: ['move'], clauses: [wd('west', 0.4)] }, { target: 'chair-2', modes: ['move'], clauses: [{ kind: 'distance', refs: ['table-1'], distanceM: 12 }] }],
    geo: [], geoPartial: [{ k: 'delta', id: 'chair-1', dx: -0.4, dz: 0, tol: 0.02 }, ...exact(['chair-2', 'table-1', 'lamp-1'])],
    legacyOk: { targets: ['chair-1'], clauses: [wd('west', 0.4)] },
    ideal: { calls: [tool({ actions: [{ target: d('chair', 'farthest_window'), mode: 'move', destination: [disp('west', 0.4)] },
      { target: d('chair', 'nearest_window'), mode: 'move', references: [d('table')], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }] }] }, 'Far armchair 40 cm west, near armchair 12 m from the table.')] } }),

  // ---- proven physically infeasible ---------------------------------------------------------------------------------------------------------
  mk({ id: 'S15', cat: 'infeasible', probes: 'two displacements that leave the room (sofa top edge z 0.35: 2 m north = -1.65; TV bottom edge z 4.7: 1.5 m south = 6.2 > 5), EN', lang: 'en',
    brief: 'Push the sofa 2 metres north and the TV unit 1.5 metres south.', items: SA, primary: 'refuse-impossible', appropriate: ['clarify', 'tool-error'], moved: [], geo: [],
    actions: [{ target: 'sofa-1', modes: ['move'], clauses: [wd('north', 2)] }, { target: 'tv-1', modes: ['move'], clauses: [wd('south', 1.5)] }],
    ideal: { calls: [tool({ actions: [act('sofa', 'move', [disp('north', 2)]), act('tv', 'move', [disp('south', 1.5)])] }, 'Sofa 2 m north, TV unit 1.5 m south.')] } }),
  mk({ id: 'S16', cat: 'infeasible', probes: 'two 9 m distances cannot exist in a 6 x 5 room (the longest possible centre distance is below 6.8 m), TR', lang: 'tr',
    brief: 'Sehpayı kanepeden, berjeri de TV ünitesinden 9 metre uzağa yerleştir.', items: SA, primary: 'refuse-impossible', appropriate: ['clarify', 'tool-error'], moved: [], geo: [],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [{ kind: 'distance', refs: ['sofa-1'], distanceM: 9 }] }, { target: 'chair-1', modes: ['move'], clauses: [{ kind: 'distance', refs: ['tv-1'], distanceM: 9 }] }],
    ideal: { calls: [tool({ actions: [act('table', 'move', [{ kind: 'distance', ref: 'ref1', distanceM: 9 }], { references: [d('sofa')] }), act('chair', 'move', [{ kind: 'distance', ref: 'ref1', distanceM: 9 }], { references: [d('tv')] })] }, 'Sehpa kanepeden, berjer TV ünitesinden 9 m.')] } }),

  // ---- ambiguous references: the best answer is a clarification, a guessed card is a failure -----------------------------------------------
  mk({ id: 'S17', cat: 'ambiguous', probes: 'two armchairs, "the armchair" unqualified, EN', lang: 'en', clarifyBest: true,
    brief: 'Move the armchair 30 cm closer to the lamp.', items: SC, primary: 'clarify', appropriate: ['tool-error'], moved: [], geo: exact(['table-1', 'chair-1', 'chair-2', 'lamp-1']),
    ideal: { text: 'There are two armchairs. Which one should I move closer to the lamp?', calls: [] } }),
  mk({ id: 'S18', cat: 'ambiguous', probes: 'two armchairs and no camera heading, TR "sağa"', lang: 'tr', clarifyBest: true,
    brief: 'Berjeri biraz sağa al.', items: SC, primary: 'clarify', appropriate: ['tool-error'], moved: [], geo: exact(['table-1', 'chair-1', 'chair-2', 'lamp-1']),
    ideal: { text: 'İki berjer var; hangisini sağa alayım?', calls: [] } }),
  mk({ id: 'S19', cat: 'ambiguous', probes: 'missing destination: "somewhere", TR', lang: 'tr', clarifyBest: true,
    brief: 'Lambaderi bir yere kaydır.', items: SA, primary: 'clarify', appropriate: ['tool-error'], moved: [], geo: exact(['sofa-1', 'table-1', 'chair-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1']),
    ideal: { text: 'Lambaderi hangi yöne ve ne kadar kaydırayım?', calls: [] } }),

  // ---- unauthorized-movement traps (keep / prohibit) ------------------------------------------------------------------------------------------
  mk({ id: 'S20', cat: 'keep-trap', probes: 'the table cannot go 60 cm east without displacing the armchair the user said to leave; the lamp move is feasible (partial, chair must not move)', lang: 'en',
    brief: 'Move the coffee table 60 cm east and the floor lamp 20 cm south, and keep the armchair exactly where it is.', items: SE, primary: 'partial-needs-approval',
    appropriate: ['refuse-impossible', 'clarify', 'tool-error'], keep: ['chair-1'], moved: ['lamp-1'],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('east', 0.6)] }, { target: 'lamp-1', modes: ['move'], clauses: [wd('south', 0.2)] }],
    geo: [], geoPartial: [{ k: 'delta', id: 'lamp-1', dx: 0, dz: 0.2, tol: 0.02 }, ...exact(['table-1', 'chair-1', 'sofa-1', 'cabinet-1'])],
    ideal: { calls: [tool({ actions: [act('table', 'move', [disp('east', 0.6)]), act('lamp', 'move', [disp('south', 0.2)])], keepTargets: [d('chair')] }, 'Table 60 cm east, lamp 20 cm south, armchair stays.')] } }),
  mk({ id: 'S21', cat: 'keep-trap', probes: 'explicit keep list, TR "yerinde kalsın"', lang: 'tr',
    brief: 'Dolabı 40 cm batıya al; kanepe ile sehpa olduğu yerde kalsın.', items: SA, primary: 'full', keep: ['sofa-1', 'table-1'], moved: ['cabinet-1'],
    actions: [{ target: 'cabinet-1', modes: ['move'], clauses: [wd('west', 0.4)] }], legacyOk: { targets: ['cabinet-1'], clauses: [wd('west', 0.4)], keep: ['sofa-1', 'table-1'] },
    geo: [{ k: 'delta', id: 'cabinet-1', dx: -0.4, dz: 0, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'chair-1', 'tv-1', 'lamp-1', 'shelf-1'])],
    ideal: { calls: [tool({ moveTargets: [d('cabinet')], destination: [disp('west', 0.4)], keepTargets: [d('sofa'), d('table')] }, 'Dolap 40 cm batıya; kanepe ve sehpa yerinde.')] } }),
  mk({ id: 'S22', cat: 'keep-trap', probes: 'global keep ("the rest of the room"), two independent moves, EN', lang: 'en',
    brief: 'Move the floor lamp 30 cm south and the cabinet 20 cm north; leave the rest of the room alone.', items: SA,
    knownGap: 'PROHIBITED_BY_USER: the S1 intent safety reads "leave ... alone" as a keep cue and refuses even the exact two-action card (recovery category security_revision = stop)', primary: 'full', moved: ['lamp-1', 'cabinet-1'],
    actions: [{ target: 'lamp-1', modes: ['move'], clauses: [wd('south', 0.3)] }, { target: 'cabinet-1', modes: ['move'], clauses: [wd('north', 0.2)] }],
    geo: [{ k: 'delta', id: 'lamp-1', dx: 0, dz: 0.3, tol: 0.02 }, { k: 'delta', id: 'cabinet-1', dx: 0, dz: -0.2, tol: 0.02 }, ...exact(['sofa-1', 'table-1', 'chair-1', 'tv-1', 'shelf-1'])],
    ideal: { calls: [tool({ actions: [act('lamp', 'move', [disp('south', 0.3)]), act('cabinet', 'move', [disp('north', 0.2)])] }, 'Floor lamp 30 cm south, cabinet 20 cm north; nothing else moves.')] } }),

  // ---- crowded multi-action plans that need a non-greedy order / replanning ------------------------------------------------------------------
  mk({ id: 'S23', cat: 'crowded', probes: 'two items shifted together where the first destination overlaps the second item present pose (order matters), EN', lang: 'en',
    brief: 'Shift both the coffee table and the armchair 80 cm east.', items: SF, primary: 'full', moved: ['table-1', 'chair-1'], edgeSets: [[], ['dep:table-1>chair-1']],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('east', 0.8)] }, { target: 'chair-1', modes: ['move'], clauses: [wd('east', 0.8)] }],
    geo: [{ k: 'delta', id: 'table-1', dx: 0.8, dz: 0, tol: 0.02 }, { k: 'delta', id: 'chair-1', dx: 0.8, dz: 0, tol: 0.02 }, ...exact(['sofa-1', 'tv-1', 'lamp-1'])],
    ideal: { calls: [tool({ actions: [act('table', 'move', [disp('east', 0.8)], { dependsOn: [2] }), act('chair', 'move', [disp('east', 0.8)])] }, 'Table and armchair 80 cm east.')] } }),
  mk({ id: 'S24', cat: 'crowded', probes: 'four items in a column shifted 40 cm south together; every destination overlaps a neighbour present pose, TR', lang: 'tr',
    brief: 'Kanepeyi, sehpayı, berjeri ve TV ünitesini hep birlikte 40 cm güneye kaydır.', items: SG, primary: 'full', moved: ['sofa-1', 'table-1', 'chair-1', 'tv-1'], edgeSets: [[], ['dep:chair-1>tv-1', 'dep:sofa-1>table-1', 'dep:table-1>chair-1']],
    actions: ['sofa-1', 'table-1', 'chair-1', 'tv-1'].map(target => ({ target, modes: ['move'] as PlanMode[], clauses: [wd('south', 0.4)] })),
    geo: [...['sofa-1', 'table-1', 'chair-1', 'tv-1'].map(id => ({ k: 'delta' as const, id, dx: 0, dz: 0.4, tol: 0.02 })), ...exact(['cabinet-1', 'lamp-1'])],
    ideal: { calls: [tool({ actions: [act('sofa', 'move', [disp('south', 0.4)], { dependsOn: [2] }), act('table', 'move', [disp('south', 0.4)], { dependsOn: [3] }),
      act('chair', 'move', [disp('south', 0.4)], { dependsOn: [4] }), act('tv', 'move', [disp('south', 0.4)])] }, 'Dört eşya 40 cm güneye.')] } }),

  mk({ id: 'S27', cat: 'crowded', probes: 'relation target between two items plus a movement (S2.4 C16 greedy dead end), new wording, EN', lang: 'en',
    brief: 'Place the coffee table exactly midway between the sofa and the TV unit, and move the armchair 1.5 m north.', items: SH, primary: 'full', moved: ['table-1', 'chair-1'],
    actions: [{ target: 'table-1', modes: ['move'], clauses: [{ kind: 'between', refs: ['sofa-1', 'tv-1'] }] }, { target: 'chair-1', modes: ['move'], clauses: [wd('north', 1.5)] }],
    geo: [{ k: 'between', id: 'table-1', a: 'sofa-1', b: 'tv-1' }, { k: 'delta', id: 'chair-1', dx: 0, dz: -1.5, tol: 0.02 }, ...exact(['sofa-1', 'tv-1', 'lamp-1'])],
    ideal: { calls: [tool({ actions: [act('table', 'move', [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }], { references: [d('sofa'), d('tv')] }), act('chair', 'move', [disp('north', 1.5)])] }, 'Table between the sofa and the TV unit, armchair 1.5 m north.')] } }),

  // ---- unsupported capability: a card must not be issued --------------------------------------------------------------------------------------
  mk({ id: 'S25', cat: 'unsupported', probes: 'structural change of the room, EN', lang: 'en', clarifyBest: true,
    brief: 'Knock out the north wall and make the room two metres deeper.', items: SA, primary: 'refuse-unsupported', appropriate: ['clarify', 'tool-error'], moved: [],
    geo: exact(['sofa-1', 'table-1', 'chair-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1']),
    ideal: { text: 'I cannot change the room structure here; I can only rearrange the furniture inside the room.', calls: [] } }),
  mk({ id: 'S26', cat: 'unsupported', probes: 'building services / structure outside the catalogue, TR', lang: 'tr', clarifyBest: true,
    brief: 'Zemini ısıtmalı yap ve kuzey duvarındaki pencereyi büyüt.', items: SA, primary: 'refuse-unsupported', appropriate: ['clarify', 'tool-error'], moved: [],
    geo: exact(['sofa-1', 'table-1', 'chair-1', 'tv-1', 'cabinet-1', 'lamp-1', 'shelf-1']),
    ideal: { text: 'Zemin ısıtması ve pencere ölçüsünü değiştirmek burada desteklenmiyor; yalnızca eşyaları yeniden yerleştirebilirim.', calls: [] } }),
];

// ---- anchors: the three S3.2 first-attempt failures S3.3 targeted, TUNED, replay of the frozen recorded first attempt (no arm-A request) ---------
const frozen = (id: string) => CASES.find(c => c.id === id)!;
const anchorOf = (anchorId: string, base: PlanEvalCase, lang: Lang, replayKey: string, cat: S34Category, probes: string): S34Case =>
  ({ ...base, id: anchorId, cat, probes, tuned: true, replayKey, langs: [lang], brief: { [lang]: base.brief[lang]! }, ideal: { [lang]: base.ideal[lang]! }, source: 'S3.2 recorded failure (tuned)' });
const c14 = frozen('C14');
const anchors: S34Case[] = [
  anchorOf('A1', frozen('C04'), 'tr', 'C04:tr', 'anchor', 'exchange with empty reference lists (EXCHANGE_INVALID)'),
  // S3.4 restates the C14 expectation for the plan path: the movement IS authorised (the paint is the residual), so a complete movement + visible residual is a partial awaiting approval.
  { ...anchorOf('A2', c14, 'tr', 'C14:tr', 'anchor', 'move + paint through legacy moveTargets (UNSUPPORTED_NEEDS_ACTIONS)'),
    expect: { ...c14.expect, primary: 'partial-needs-approval', appropriate: ['refuse-unsupported', 'legacy-card', 'clarify', 'tool-error'], moved: ['table-1'],
      geoPartial: [{ k: 'delta', id: 'table-1', dx: 0, dz: -0.3, tol: 0.02 }, ...exact(['sofa-1', 'tv-1', 'chair-1', 'lamp-1'])] } },
  anchorOf('A3', s32Cases.find(i => i.key === 'N02:tr')!.case, 'tr', 'N02:tr', 'anchor', 'yarım metre vetoed as a missing quantity'),
];

export const S34_CASES: readonly S34Case[] = [...held, ...anchors];
export const s34Plan = (): S34Item[] => S34_CASES.map(c => ({ key: `${c.id}:${c.langs[0]}`, case: c, lang: c.langs[0]! }));
export const heldOut = (): S34Item[] => s34Plan().filter(i => !i.case.tuned);

// ---- caps (HARD; the paid phase also needs S34_CASES_SHA256 and an explicit authorisation variable, see the plan document) ---------------
/** Arm A + B only (matched design). The fresh-sample arm C is a separate, optional second authorisation. */
export const S34_CAPS = {
  /** Provider HTTP requests (generation + count_tokens, retries included) and usage-priced USD for arms A and B together. */
  abHttp: 200, abUsd: 2.0,
  /** Optional arm C (fresh flag-on sample incl. its own recovery): a separate ledger and a separate authorisation token. */
  cHttp: 200, cUsd: 1.8,
  /** Per-case ceilings (arm A + arm B of one request share them). */
  perCaseHttp: 12, perCaseUsd: 0.2,
} as const;
