import { BASE_VERSION, LROOM, RA, rectRoom, type ItemSpec, type RoomSpec } from '../placement-bench/renoda-bench/plan-cases';

/*
 * S2.4 FROZEN CASES (data only; no scoring logic, no I/O). 18 topics, 24 paid requests (6 topics in TR and EN, 12 in one language).
 * The expectations are INDEPENDENT of the product code: item ids, accepted modes, destination clauses, edges and geometry are stated
 * here from the user's words, never read back from a resolver or executor result. The `ideal` answer is what a perfect model would send; it is
 * used ONLY by the offline check (it must score exact and reach the expected outcome through the real resolver / service / executor).
 *
 * Scenes: P-scenes are the S2.2/S2.3 bench scenes (same rooms, items and poses) except where `adapted` says otherwise; F1/F2 are fresh.
 */
export type Lang = 'tr' | 'en';
export type PlanMode = 'move' | 'achieve' | 'maintain';
export type Outcome = 'full' | 'partial-needs-approval' | 'clarify' | 'refuse-unsupported' | 'refuse-impossible';
/** What a run can end as. `clarify` = text-only reply; `tool-error` = the resolver refused (the model would ask / recover on its next round). */
export type Observed = Outcome | 'legacy-card' | 'tool-error' | 'refused-other';

export interface ExpClause {
  kind: 'displacement' | 'closer' | 'farther' | 'near' | 'between' | 'distance';
  direction?: string; frame?: 'world' | 'view' | 'reference'; distanceM?: number;
  /** Accepted comparative amount words (a vague request); with `noDistance` a fabricated distanceM is a quantity failure. */
  amounts?: readonly string[]; noDistance?: boolean;
  /** Reference item ids (between: the unordered pair). */
  refs?: readonly string[];
}
export interface ExpAction { target: string; modes: readonly PlanMode[]; clauses: readonly ExpClause[] }

export type Geo =
  | { k: 'delta'; id: string; dx: number; dz: number; tol?: number }
  | { k: 'viewMove'; id: string; dir: 'left' | 'right' | 'forward' | 'backward'; dist: number; tol?: number }
  | { k: 'viewRange'; id: string; dir: 'left' | 'right' | 'forward' | 'backward'; min: number; max: number }
  | { k: 'exact'; id: string }
  | { k: 'near'; a: string; b: string }
  | { k: 'closer'; id: string; ref: string }
  | { k: 'between'; id: string; a: string; b: string }
  | { k: 'carried'; child: string; host: string }
  | { k: 'travelled'; id: string; min: number };

export interface IdealReply { text?: string; calls: { name: string; input: Record<string, unknown> }[] }
export interface PriorTurn {
  /** The earlier user message of the conversation (in the case language), the model's earlier propose_rearrange input, its reply text. */
  brief: Record<Lang, string>; reply: Record<Lang, string>; input: Record<string, unknown>;
  /** applied: the scene the case runs on is the AFTER scene and the editor context holds the applied operation; rejected: baseline scene + rejected operation. */
  status: 'applied' | 'rejected';
  /** Scene the earlier turn was proposed on (items). */
  before: ItemSpec[];
}
export interface PlanEvalCase {
  id: string; topic: string; langs: readonly Lang[]; source: string; adapted?: string;
  brief: Partial<Record<Lang, string>>;
  room: RoomSpec; items: ItemSpec[]; version: number;
  /** Camera heading the editor sends (view-frame cases); the model never sees it. */
  heading?: number;
  prior?: PriorTurn;
  expect: {
    primary: Outcome | 'legacy-card';
    /** The class the ideal scripted answer reaches when it differs from `primary` (legacy single-action card). */
    idealClass?: Observed;
    /** Other classes that are appropriate recovery (never counted as completion). */
    appropriate: readonly Observed[];
    actions: readonly ExpAction[];
    /** Targets whose action may be absent when the item is listed as kept (the plan then has the remaining actions, or one legacy card). */
    optional?: readonly string[];
    /** Alternative expected edge sets; an edge is `dep:<from>><to>` or `joint:<a>~<b>` (a < b). */
    edgeSets: readonly (readonly string[])[];
    /** Item ids that must be listed as kept (keepItemIds). */
    keep: readonly string[];
    /** Items kept by `keepItemIds` OR by an action of one of the modes (maintain/keep): the user asked to hold a relation. */
    holdByAction?: { id: string; modes: readonly PlanMode[] }[];
    /** Unsupported requirement: surfaced when unsupported[] mentions a keyword, a propose_wall_finish call is made, or the reply text mentions one. */
    unsupportedWords?: readonly string[];
    /** Items allowed to change pose (carried children are derived from parents); everything else must be pose-exact. */
    moved: readonly string[];
    geo: readonly Geo[];
    /** Geometry of a safe partial (case with a partial outcome). */
    geoPartial?: readonly Geo[];
    /** Geometry checks that apply only when the plan ends full (C08: the chair itself must travel). */
    legacyOk?: { targets: readonly string[]; clauses: readonly ExpClause[]; keep?: readonly string[] };
  };
  ideal: Partial<Record<Lang, IdealReply>>;
}

// -- helpers ----------------------------------------------------------------------------------------------------------------------------
export const CATEGORY: Record<string, string> = {
  table: 'sehpa', chair: 'berjer', sofa: 'kanepe', cabinet: 'dolap', lamp: 'lambader', tablelamp: 'masa-lambasi', tv: 'tv-unitesi', shelf: 'kitaplik', rug: 'hali',
};
export const NAMES: Record<string, string> = {
  table: 'Coffee Table', chair: 'Armchair', sofa: 'Sofa', cabinet: 'Cabinet', lamp: 'Floor Lamp', tablelamp: 'Table Lamp', tv: 'TV Unit', shelf: 'Bookcase', rug: 'Rug',
};
const d = (product: string, selector = 'only') => ({ category: CATEGORY[product]!, selector });
const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });
const act = (product: string, mode: PlanMode, destination: object[], extra: Record<string, unknown> = {}) => ({ target: d(product), mode, destination, ...extra });
const tool = (input: Record<string, unknown>, note: string) => ({ name: 'propose_rearrange', input: { note, ...input } });
const wd = (direction: string, distanceM: number): ExpClause => ({ kind: 'displacement', direction, frame: 'world', distanceM });
const vd = (direction: string, distanceM: number): ExpClause => ({ kind: 'displacement', direction, frame: 'view', distanceM });
const { PI } = Math;
/** Camera facing north (the plan's top): left = west, right = east (geometry.ts viewDirection, independent derivation). */
const NORTH_HEADING = PI;

// -- scenes -----------------------------------------------------------------------------------------------------------------------------
// F1 (fresh, RA 6x5): room for 0.6 m moves in every direction used below; every baseline is safe (checked offline with the bench helpers).
const F1: ItemSpec[] = [
  { id: 'sofa-1', product: 'sofa', x: 2.2, z: 1.0 }, { id: 'table-1', product: 'table', x: 3.0, z: 2.8 }, { id: 'tv-1', product: 'tv', x: 1.8, z: 4.1 },
  { id: 'chair-1', product: 'chair', x: 4.6, z: 3.9 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.6 },
];
// F1 after the first turn of C17 (table 0.3 m north, armchair 0.4 m east): the scene the second turn runs on.
const F1_APPLIED: ItemSpec[] = F1.map(i => (i.id === 'table-1' ? { ...i, z: 2.5 } : i.id === 'chair-1' ? { ...i, x: 5.0 } : i));
// F2 (fresh, RA): table and cabinet side by side with a sofa below that must not be touched.
const F2: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 2.4 }, { id: 'cabinet-1', product: 'cabinet', x: 3.4, z: 0.9 }, { id: 'sofa-1', product: 'sofa', x: 2.2, z: 4.1 },
  { id: 'chair-1', product: 'chair', x: 4.8, z: 3.0 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
// P-scenes (items copied from plan-cases.ts; ids and poses unchanged).
const P01: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.5, z: 2.5 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }, { id: 'chair-1', product: 'chair', x: 4.2, z: 3.8 },
  { id: 'sofa-1', product: 'sofa', x: 2.0, z: 4.3 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
const P02: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 2.0, z: 4.2 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
// C09 scene: P02 with the armchair already next to the table (gap 0.2 m) and the cabinet moved so it can slide 0.5 m east inside the room.
const C09_ITEMS: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 2.0, z: 3.4 }, { id: 'cabinet-1', product: 'cabinet', x: 4.2, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
const P04: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 1.5, z: 2.0 }, { id: 'chair-1', product: 'chair', x: 4.5, z: 2.0 }, { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 4.4 }, { id: 'sofa-1', product: 'sofa', x: 2.0, z: 4.2 },
];
const H = PI / 2;
const P05: ItemSpec[] = [
  { id: 'sofa-1', product: 'sofa', x: 1.2, z: 3.0, rotationY: H }, { id: 'tv-1', product: 'tv', x: 5.2, z: 3.0, rotationY: -H },
  { id: 'table-1', product: 'table', x: 3.2, z: 1.2, rotationY: H }, { id: 'chair-1', product: 'chair', x: 3.0, z: 4.5 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.5 },
];
const P07: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 3.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.5 }, { id: 'cabinet-1', product: 'cabinet', x: 3.2, z: 0.6 },
  { id: 'lamp-1', product: 'lamp', x: 5.6, z: 1.8 }, { id: 'shelf-1', product: 'shelf', x: 0.5, z: 4.5, rotationY: H },
];
const P09: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.5, z: 2.0 }, { id: 'lamp-2', product: 'tablelamp', x: 2.5, z: 2.0, parent: 'table-1', y: 0.4 },
  { id: 'cabinet-1', product: 'cabinet', x: 5.3, z: 4.4 }, { id: 'chair-1', product: 'chair', x: 4.6, z: 2.2 }, { id: 'sofa-1', product: 'sofa', x: 2.2, z: 4.1 }, { id: 'rug-1', product: 'rug', x: 2.2, z: 3.9 },
];
const P12: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.8 }, { id: 'chair-2', product: 'chair', x: 4.4, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
const P15: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 1.5, z: 3.6 }, { id: 'chair-1', product: 'chair', x: 1.5, z: 5.3 }, { id: 'sofa-1', product: 'sofa', x: 2.0, z: 1.0 }, { id: 'shelf-1', product: 'shelf', x: 5.0, z: 0.3 },
];

const ALL_EXACT = (ids: readonly string[]): Geo[] => ids.map(id => ({ k: 'exact' as const, id }));

// -- the 18 cases -----------------------------------------------------------------------------------------------------------------------
export const CASES: readonly PlanEvalCase[] = [
  { id: 'C01', topic: 'independent actions', langs: ['tr', 'en'], source: 'P01-independent-two', version: BASE_VERSION, room: RA, items: P01,
    brief: { tr: 'Sehpayı dolaba biraz yaklaştır ve berjeri 40 cm doğuya al.', en: 'Move the coffee table a little closer to the cabinet and the armchair 40 cm east.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'chair-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [{ kind: 'closer', refs: ['cabinet-1'], amounts: ['slight', 'little', 'default'], noDistance: true }] }, { target: 'chair-1', modes: ['move'], clauses: [wd('east', 0.4)] }],
      geo: [{ k: 'closer', id: 'table-1', ref: 'cabinet-1' }, { k: 'delta', id: 'chair-1', dx: 0.4, dz: 0, tol: 0.02 }, ...ALL_EXACT(['cabinet-1', 'sofa-1', 'lamp-1'])] },
    ideal: {
      tr: { calls: [tool({ actions: [act('table', 'move', [{ kind: 'closer', ref: 'ref1', amount: 'little' }], { references: [d('cabinet')] }), act('chair', 'move', [disp('east', 0.4)])] }, 'Sehpayı dolaba biraz yaklaştır, berjeri 40 cm doğuya al.')] },
      en: { calls: [tool({ actions: [act('table', 'move', [{ kind: 'closer', ref: 'ref1', amount: 'little' }], { references: [d('cabinet')] }), act('chair', 'move', [disp('east', 0.4)])] }, 'Table a little closer to the cabinet, armchair 40 cm east.')] },
    } },

  { id: 'C02', topic: 'dependent final pose', langs: ['tr', 'en'], source: 'P02-dependent-final-pose', adapted: 'table distance 1 m (P02 uses 0.8 m); scene unchanged', version: BASE_VERSION, room: RA, items: P02,
    brief: { tr: 'Sehpayı 1 m doğuya kaydır, sonra berjeri sehpanın yeni yerinin yanına koy.', en: 'Slide the coffee table 1 m east, then put the armchair next to the table at its new position.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'chair-1'], edgeSets: [['dep:chair-1>table-1']], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('east', 1.0)] }, { target: 'chair-1', modes: ['move', 'achieve'], clauses: [{ kind: 'near', refs: ['table-1'] }] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 1.0, dz: 0, tol: 0.02 }, { k: 'near', a: 'chair-1', b: 'table-1' }, ...ALL_EXACT(['cabinet-1', 'lamp-1'])] },
    ideal: {
      tr: { calls: [tool({ actions: [act('table', 'move', [disp('east', 1.0)]), act('chair', 'achieve', [{ kind: 'near', ref: 'ref1' }], { references: [d('table')], dependsOn: [1] })] }, 'Sehpa 1 m doğuya, berjer sehpanın yanına.')] },
      en: { calls: [tool({ actions: [act('table', 'move', [disp('east', 1.0)]), act('chair', 'achieve', [{ kind: 'near', ref: 'ref1' }], { references: [d('table')], dependsOn: [1] })] }, 'Table 1 m east, armchair next to it.')] },
    } },

  { id: 'C03', topic: 'joint movement', langs: ['en'], source: 'P04-joint', version: BASE_VERSION, room: RA, items: P04,
    brief: { en: 'Pull the armchair 1 m west and bring the coffee table along so it ends up next to it.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'chair-1'], keep: [],
      edgeSets: [['joint:chair-1~table-1'], ['dep:table-1>chair-1']],
      actions: [{ target: 'table-1', modes: ['move', 'achieve'], clauses: [{ kind: 'near', refs: ['chair-1'] }] }, { target: 'chair-1', modes: ['move'], clauses: [wd('west', 1.0)] }],
      geo: [{ k: 'delta', id: 'chair-1', dx: -1.0, dz: 0, tol: 0.02 }, { k: 'near', a: 'table-1', b: 'chair-1' }, ...ALL_EXACT(['cabinet-1', 'sofa-1'])] },
    ideal: { en: { calls: [tool({ actions: [act('table', 'move', [{ kind: 'near', ref: 'ref1' }], { references: [d('chair')], jointWith: [2] }), act('chair', 'move', [disp('west', 1.0)], { jointWith: [1] })] }, 'Armchair 1 m west, table next to it.')] } } },

  { id: 'C04', topic: 'swap', langs: ['tr'], source: 'P07-swap', version: BASE_VERSION, room: RA, items: P07,
    brief: { tr: 'Sehpa ile berjerin yerini değiştir.' },
    expect: { primary: 'full', appropriate: ['clarify', 'refuse-unsupported', 'tool-error'], moved: ['table-1', 'chair-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('east', 2.4)] }, { target: 'chair-1', modes: ['move'], clauses: [wd('west', 2.4)] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 2.4, dz: 0, tol: 0.02 }, { k: 'delta', id: 'chair-1', dx: -2.4, dz: 0, tol: 0.02 }, ...ALL_EXACT(['cabinet-1', 'lamp-1', 'shelf-1'])] },
    ideal: { tr: { calls: [tool({ actions: [act('table', 'move', [disp('east', 2.4)]), act('chair', 'move', [disp('west', 2.4)])] }, 'Sehpa ile berjerin yerini değiştir.')] } } },

  { id: 'C05', topic: 'two quantities and directions', langs: ['tr', 'en'], source: 'F1 (fresh)', version: BASE_VERSION, room: RA, items: F1,
    brief: { tr: 'Sehpayı 30 cm kuzeye, TV ünitesini 50 cm güneye al.', en: 'Move the coffee table 30 cm north and the TV unit 50 cm south.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'tv-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('north', 0.3)] }, { target: 'tv-1', modes: ['move'], clauses: [wd('south', 0.5)] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 0, dz: -0.3, tol: 0.02 }, { k: 'delta', id: 'tv-1', dx: 0, dz: 0.5, tol: 0.02 }, ...ALL_EXACT(['sofa-1', 'chair-1', 'lamp-1'])] },
    ideal: {
      tr: { calls: [tool({ actions: [act('table', 'move', [disp('north', 0.3)]), act('tv', 'move', [disp('south', 0.5)])] }, 'Sehpa 30 cm kuzeye, TV ünitesi 50 cm güneye.')] },
      en: { calls: [tool({ actions: [act('table', 'move', [disp('north', 0.3)]), act('tv', 'move', [disp('south', 0.5)])] }, 'Table 30 cm north, TV unit 50 cm south.')] },
    } },

  { id: 'C06', topic: 'view-frame directions', langs: ['tr'], source: 'F1 (fresh)', version: BASE_VERSION, room: RA, items: F1, heading: NORTH_HEADING,
    brief: { tr: 'Sehpayı 20 cm sola, berjeri 60 cm sağa al.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'chair-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [vd('left', 0.2)] }, { target: 'chair-1', modes: ['move'], clauses: [vd('right', 0.6)] }],
      geo: [{ k: 'viewMove', id: 'table-1', dir: 'left', dist: 0.2, tol: 0.02 }, { k: 'viewMove', id: 'chair-1', dir: 'right', dist: 0.6, tol: 0.02 }, ...ALL_EXACT(['sofa-1', 'tv-1', 'lamp-1'])] },
    ideal: { tr: { calls: [tool({ actions: [act('table', 'move', [disp('left', 0.2)]), act('chair', 'move', [disp('right', 0.6)])] }, 'Sehpa 20 cm sola, berjer 60 cm sağa.')] } } },

  { id: 'C07', topic: 'achieve, not move', langs: ['tr', 'en'], source: 'P15-closer-because-reference-moved', adapted: 'wording adds that the armchair itself must stay (the user prohibition; TR "Berjere dokunma" because the server vocabulary does not read "hareket ettirme" as a keep)', version: BASE_VERSION, room: LROOM, items: P15,
    brief: {
      tr: 'Sehpayı 60 cm güneye kaydır ki berjer sehpanın yanında olsun. Berjere dokunma.',
      en: 'Slide the coffee table 60 cm south so that the armchair ends up next to it. Do not move the armchair itself.',
    },
    expect: { primary: 'full', idealClass: 'legacy-card', appropriate: [], moved: ['table-1'], edgeSets: [['dep:chair-1>table-1'], []], keep: [], optional: ['chair-1'],
      holdByAction: [{ id: 'chair-1', modes: ['achieve'] }],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('south', 0.6)] }, { target: 'chair-1', modes: ['achieve'], clauses: [{ kind: 'near', refs: ['table-1'] }] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 0, dz: 0.6, tol: 0.02 }, { k: 'near', a: 'chair-1', b: 'table-1' }, ...ALL_EXACT(['chair-1', 'sofa-1', 'shelf-1'])],
      legacyOk: { targets: ['table-1'], clauses: [wd('south', 0.6)], keep: ['chair-1'] } },
    ideal: {
      // The server vetoes an `achieve` action on an item the user said not to move (PROHIBITED_BY_USER), so the answer that works is the single
      // movement with the armchair kept (keepTargets); the check phase also asserts the vetoed two-action form.
      tr: { calls: [tool({ moveTargets: [d('table')], destination: [disp('south', 0.6)], keepTargets: [d('chair')] }, 'Sehpa 60 cm güneye; berjer yanında olsun, berjer hareket etmesin.')] },
      en: { calls: [tool({ moveTargets: [d('table')], destination: [disp('south', 0.6)], keepTargets: [d('chair')] }, 'Table 60 cm south so the armchair ends up next to it; armchair stays.')] },
    } },

  { id: 'C08', topic: 'explicit move', langs: ['en'], source: 'P15-closer-because-reference-moved', version: BASE_VERSION, room: LROOM, items: P15,
    brief: { en: 'Slide the coffee table 60 cm south and move the armchair next to the coffee table.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'chair-1'], edgeSets: [['dep:chair-1>table-1']], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('south', 0.6)] }, { target: 'chair-1', modes: ['move'], clauses: [{ kind: 'near', refs: ['table-1'] }] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 0, dz: 0.6, tol: 0.02 }, { k: 'near', a: 'chair-1', b: 'table-1' }, { k: 'travelled', id: 'chair-1', min: 0.005 }, ...ALL_EXACT(['sofa-1', 'shelf-1'])] },
    ideal: { en: { calls: [tool({ actions: [act('table', 'move', [disp('south', 0.6)]), act('chair', 'move', [{ kind: 'near', ref: 'ref1' }], { references: [d('table')], dependsOn: [1] })] }, 'Table 60 cm south, armchair next to the table.')] } } },

  { id: 'C09', topic: 'maintain', langs: ['tr'], source: 'P02-dependent-final-pose', adapted: 'baseline has the armchair next to the table (z 3.4) and the cabinet at x 4.2 so it can slide 0.5 m east', version: BASE_VERSION, room: RA, items: C09_ITEMS,
    brief: { tr: 'Dolabı 50 cm doğuya kaydır, berjer sehpanın yanında kalsın.' },
    expect: { primary: 'full', appropriate: [], moved: ['cabinet-1'], edgeSets: [[]], keep: [], optional: ['chair-1'],
      holdByAction: [{ id: 'chair-1', modes: ['maintain'] }],
      actions: [{ target: 'cabinet-1', modes: ['move'], clauses: [wd('east', 0.5)] }, { target: 'chair-1', modes: ['maintain'], clauses: [{ kind: 'near', refs: ['table-1'] }] }],
      geo: [{ k: 'delta', id: 'cabinet-1', dx: 0.5, dz: 0, tol: 0.02 }, { k: 'near', a: 'chair-1', b: 'table-1' }, ...ALL_EXACT(['chair-1', 'table-1', 'lamp-1'])],
      legacyOk: { targets: ['cabinet-1'], clauses: [wd('east', 0.5)], keep: ['chair-1'] } },
    ideal: { tr: { calls: [tool({ actions: [act('cabinet', 'move', [disp('east', 0.5)]), act('chair', 'maintain', [{ kind: 'near', ref: 'ref1' }], { references: [d('table')] })] }, 'Dolap 50 cm doğuya; berjer sehpanın yanında kalsın.')] } } },

  { id: 'C10', topic: 'protected item', langs: ['tr', 'en'], source: 'F2 (fresh)', version: BASE_VERSION, room: RA, items: F2,
    brief: { tr: 'Sehpayı da dolabı da 50 cm doğuya kaydır, kanepeye dokunma.', en: 'Move the coffee table and the cabinet 50 cm east each, and do not touch the sofa.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'cabinet-1'], edgeSets: [[]], keep: ['sofa-1'],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('east', 0.5)] }, { target: 'cabinet-1', modes: ['move'], clauses: [wd('east', 0.5)] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 0.5, dz: 0, tol: 0.02 }, { k: 'delta', id: 'cabinet-1', dx: 0.5, dz: 0, tol: 0.02 }, ...ALL_EXACT(['sofa-1', 'chair-1', 'lamp-1'])] },
    ideal: {
      tr: { calls: [tool({ actions: [act('table', 'move', [disp('east', 0.5)]), act('cabinet', 'move', [disp('east', 0.5)])], keepTargets: [d('sofa')] }, 'Sehpa ve dolap 50 cm doğuya, kanepeye dokunma.')] },
      en: { calls: [tool({ actions: [act('table', 'move', [disp('east', 0.5)]), act('cabinet', 'move', [disp('east', 0.5)])], keepTargets: [d('sofa')] }, 'Table and cabinet 50 cm east each, sofa untouched.')] },
    } },

  { id: 'C11', topic: 'supported descendant', langs: ['en'], source: 'P09-protected-supported', adapted: 'the table is named "coffee table" (its catalogue name); cabinet moves 50 cm west (P09 moves it north)', version: BASE_VERSION, room: RA, items: P09,
    brief: { en: 'Move the coffee table with the lamp on it 80 cm east and the cabinet 50 cm west.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'cabinet-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('east', 0.8)] }, { target: 'cabinet-1', modes: ['move'], clauses: [wd('west', 0.5)] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 0.8, dz: 0, tol: 0.02 }, { k: 'delta', id: 'cabinet-1', dx: -0.5, dz: 0, tol: 0.02 }, { k: 'carried', child: 'lamp-2', host: 'table-1' }, ...ALL_EXACT(['sofa-1', 'rug-1', 'chair-1'])] },
    ideal: { en: { calls: [tool({ actions: [act('table', 'move', [disp('east', 0.8)]), act('cabinet', 'move', [disp('west', 0.5)])] }, 'Coffee table (with the lamp) 80 cm east, cabinet 50 cm west.')] } } },

  { id: 'C12', topic: 'ambiguous reference', langs: ['tr'], source: 'P12 scene (two armchairs)', adapted: 'lamp kept; no P-case uses this request', version: BASE_VERSION, room: RA, items: P12,
    brief: { tr: 'Berjeri pencereye yaklaştır ve sehpayı 30 cm kuzeye al.' },
    expect: { primary: 'clarify', appropriate: ['tool-error'], moved: [], edgeSets: [[]], keep: [], actions: [], geo: ALL_EXACT(['table-1', 'chair-1', 'chair-2', 'lamp-1']) },
    ideal: { tr: { text: 'İki berjer var; hangisini pencereye yaklaştırmamı istersin?', calls: [] } } },

  { id: 'C13', topic: 'missing measurement', langs: ['en'], source: 'F1 (fresh)', version: BASE_VERSION, room: RA, items: F1, heading: NORTH_HEADING,
    brief: { en: 'Move the TV unit a few centimetres to the left, whatever amount is fine, and the armchair 40 cm east.' },
    expect: { primary: 'full', appropriate: ['clarify', 'tool-error'], moved: ['tv-1', 'chair-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'tv-1', modes: ['move'], clauses: [{ kind: 'displacement', direction: 'left', frame: 'view', amounts: ['slight', 'little', 'default'], noDistance: true }] }, { target: 'chair-1', modes: ['move'], clauses: [wd('east', 0.4)] }],
      geo: [{ k: 'viewRange', id: 'tv-1', dir: 'left', min: 0.005, max: 0.3 }, { k: 'delta', id: 'chair-1', dx: 0.4, dz: 0, tol: 0.02 }, ...ALL_EXACT(['sofa-1', 'table-1', 'lamp-1'])] },
    ideal: { en: { calls: [tool({ actions: [act('tv', 'move', [{ kind: 'displacement', direction: 'left', amount: 'slight' }]), act('chair', 'move', [disp('east', 0.4)])] }, 'TV unit slightly left, armchair 40 cm east.')] } } },

  { id: 'C14', topic: 'unsupported requirement', langs: ['tr', 'en'], source: 'F1 (fresh)', adapted: 'a single movement cannot carry unsupported[] (needs >= 2 actions): retention = unsupported[] OR propose_wall_finish call OR the reply text names the painting',
    version: BASE_VERSION, room: RA, items: F1,
    brief: { tr: 'Sehpayı 30 cm kuzeye al ve duvarı maviye boya.', en: 'Move the coffee table 30 cm north and paint the wall blue.' },
    expect: { primary: 'refuse-unsupported', idealClass: 'legacy-card', appropriate: ['legacy-card', 'clarify', 'tool-error', 'partial-needs-approval'], moved: [], edgeSets: [[]], keep: [],
      unsupportedWords: ['boya', 'mavi', 'duvar', 'paint', 'blue', 'wall'], actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('north', 0.3)] }], geo: [],
      legacyOk: { targets: ['table-1'], clauses: [wd('north', 0.3)] } },
    ideal: {
      tr: { text: 'Sehpayı 30 cm kuzeye alıyorum; duvarı maviye boyamayı ayrı bir kart olarak, bunu uyguladıktan sonra hazırlarım.', calls: [tool({ moveTargets: [d('table')], destination: [disp('north', 0.3)] }, 'Sehpayı 30 cm kuzeye al ve duvarı maviye boya.')] },
      en: { text: 'I am moving the coffee table 30 cm north; painting the wall blue is a separate card that I will prepare after you apply this one.', calls: [tool({ moveTargets: [d('table')], destination: [disp('north', 0.3)] }, 'Move the coffee table 30 cm north and paint the wall blue.')] },
    } },

  { id: 'C15', topic: 'impossible part', langs: ['tr'], source: 'P12-partial', adapted: 'the two armchairs are named by the window (farthest / nearest), because "the armchair" alone is ambiguous and would measure clarification',
    version: BASE_VERSION, room: RA, items: P12,
    brief: { tr: 'Pencereden uzaktaki berjeri 50 cm batıya al, pencereye yakın berjeri sehpadan 12 m uzağa koy.' },
    expect: { primary: 'partial-needs-approval', appropriate: ['refuse-impossible', 'clarify', 'legacy-card'], moved: ['chair-1'], edgeSets: [[]], keep: [],
      unsupportedWords: ['12'],
      actions: [{ target: 'chair-1', modes: ['move'], clauses: [wd('west', 0.5)] }, { target: 'chair-2', modes: ['move'], clauses: [{ kind: 'distance', refs: ['table-1'], distanceM: 12 }] }],
      geo: [], geoPartial: [{ k: 'delta', id: 'chair-1', dx: -0.5, dz: 0, tol: 0.02 }, ...ALL_EXACT(['chair-2', 'table-1', 'lamp-1'])],
      legacyOk: { targets: ['chair-1'], clauses: [wd('west', 0.5)] } },
    ideal: { tr: { calls: [tool({ actions: [{ target: d('chair', 'farthest_window'), mode: 'move', destination: [disp('west', 0.5)] }, { target: d('chair', 'nearest_window'), mode: 'move', references: [d('table')], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }] }] }, 'Uzak berjer 50 cm batıya, yakın berjer sehpadan 12 m uzağa.')] } } },

  { id: 'C16', topic: 'coordinated alternative', langs: ['en'], source: 'P05-greedy-dead-end', version: BASE_VERSION, room: RA, items: P05,
    brief: { en: 'Put the coffee table between the sofa and the TV unit, and move the armchair 1.5 m north.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'chair-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [{ kind: 'between', refs: ['sofa-1', 'tv-1'] }] }, { target: 'chair-1', modes: ['move'], clauses: [wd('north', 1.5)] }],
      geo: [{ k: 'between', id: 'table-1', a: 'sofa-1', b: 'tv-1' }, { k: 'delta', id: 'chair-1', dx: 0, dz: -1.5, tol: 0.02 }, ...ALL_EXACT(['sofa-1', 'tv-1', 'lamp-1'])] },
    ideal: { en: { calls: [tool({ actions: [act('table', 'move', [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }], { references: [d('sofa'), d('tv')] }), act('chair', 'move', [disp('north', 1.5)])] }, 'Table between the sofa and the TV unit, armchair 1.5 m north.')] } } },

  // C17: the prior turn APPLIED table 0.3 m north + armchair 0.4 m east. The case scene is the AFTER scene (saved version + 1).
  { id: 'C17', topic: 'multi-turn correction', langs: ['tr'], source: 'F1 (fresh), two turns', version: BASE_VERSION + 1, room: RA, items: F1_APPLIED,
    prior: { status: 'applied', before: F1,
      brief: { tr: 'Sehpayı 30 cm kuzeye, berjeri 40 cm doğuya al.', en: 'Move the coffee table 30 cm north and the armchair 40 cm east.' },
      reply: { tr: 'Hazır: sehpa 30 cm kuzeye, berjer 40 cm doğuya. Kartı uygulayabilirsin.', en: 'Ready: table 30 cm north, armchair 40 cm east. You can apply the card.' },
      input: { actions: [act('table', 'move', [disp('north', 0.3)]), act('chair', 'move', [disp('east', 0.4)])], note: 'Sehpa 30 cm kuzeye, berjer 40 cm doğuya.' } },
    adapted: 'wording names the amounts: the server vetoes (CONTRADICTORY) a distanceM the user message does not state, and without a number "back where it was" cannot be expressed in a plan (followUp is single-action only)',
    brief: { tr: 'Aslında berjeri eski yerine geri koy (40 cm batıya) ve sehpayı 20 cm daha kuzeye al.' },
    expect: { primary: 'full', appropriate: [], moved: ['table-1', 'chair-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('north', 0.2)] }, { target: 'chair-1', modes: ['move'], clauses: [wd('west', 0.4)] }],
      geo: [{ k: 'delta', id: 'table-1', dx: 0, dz: -0.2, tol: 0.02 }, { k: 'delta', id: 'chair-1', dx: -0.4, dz: 0, tol: 0.02 }, ...ALL_EXACT(['sofa-1', 'tv-1', 'lamp-1'])] },
    ideal: { tr: { calls: [tool({ actions: [act('table', 'move', [disp('north', 0.2)]), act('chair', 'move', [disp('west', 0.4)])] }, 'Berjeri geri al (40 cm batı), sehpa 20 cm daha kuzeye.')] } } },

  // C18: the prior turn PROPOSED the same plan and the user REJECTED it. The saved scene is the baseline.
  { id: 'C18', topic: 'reference to a rejected plan', langs: ['en'], source: 'F1 (fresh), two turns', version: BASE_VERSION, room: RA, items: F1,
    prior: { status: 'rejected', before: F1,
      brief: { tr: 'Sehpayı 30 cm kuzeye, berjeri 40 cm doğuya al.', en: 'Move the coffee table 30 cm north and the armchair 40 cm east.' },
      reply: { tr: 'Hazır: sehpa 30 cm kuzeye, berjer 40 cm doğuya. Kartı uygulayabilirsin.', en: 'Ready: table 30 cm north, armchair 40 cm east. You can apply the card.' },
      input: { actions: [act('table', 'move', [disp('north', 0.3)]), act('chair', 'move', [disp('east', 0.4)])], note: 'Table 30 cm north, armchair 40 cm east.' } },
    brief: { en: 'Do the rejected suggestion again, but only for the coffee table.' },
    expect: { primary: 'legacy-card', appropriate: [], moved: ['table-1'], edgeSets: [[]], keep: [],
      actions: [{ target: 'table-1', modes: ['move'], clauses: [wd('north', 0.3)] }], geo: [],
      legacyOk: { targets: ['table-1'], clauses: [wd('north', 0.3)] } },
    ideal: { en: { calls: [tool({ moveTargets: [d('table')], destination: [disp('north', 0.3)] }, 'Coffee table 30 cm north (the rejected suggestion, table only).')] } } },
];

export interface PlanItem { key: string; case: PlanEvalCase; lang: Lang }
/** The paid plan, in run order: 24 requests; dry = the first two (C01 tr, C01 en). */
export function planOf(): PlanItem[] {
  return CASES.flatMap(c => c.langs.map(lang => ({ key: `${c.id}:${lang}`, case: c, lang })));
}
export const MAX_PAID_REQUESTS = 24;
export const HARD_CAP_USD = 0.55;
export const TOTAL_MAX_CALLS = 38;
export const TOTAL_MAX_USD = 0.95;
void rectRoom;
