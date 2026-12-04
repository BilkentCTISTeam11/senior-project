import { PRODUCTS, SCENES as BENCH_SCENES, type SceneSpec } from '../placement-bench/renoda-bench/cases';

/*
 * Fixtures, expectations and scorers of the RenodaIntent semantic evaluation (renoda-intent-semantics.live.ts). Pure data and pure
 * functions: no key, no network, no guard import, so the offline check mode and the unit assertions share exactly the code a live
 * run scores with. Nothing here grades layout success; it grades what the MODEL said:
 *   chat stage      (1) intent classification  (2) reference resolution (selectors -> item ids through the real target-resolver)
 *   relations stage (3) operation parameters (destination kind, amount, direction, frame, distanceM, referenceId after alias translation)
 *   both            (4) overall semantic accuracy per case = every applicable field matches.
 */

export type Lang = 'tr' | 'en';
export const LANGS: readonly Lang[] = ['tr', 'en'];
export type Stage = 'chat' | 'relations';

// -- scenes (7 x 5 m living room of RenodaBench; `living2` adds a second armchair so selectors matter) ------------------------------------
const H = Math.PI / 2;
export const NAMES: Record<string, string> = {
  tv: 'TV Unit', sofa: 'Sofa', table: 'Coffee Table', chair: 'Armchair', lamp: 'Floor Lamp', shelf: 'Bookcase',
};
export const SCENE_SPECS: Record<'living' | 'living2' | 'between', SceneSpec> = {
  living: BENCH_SCENES.living,
  between: BENCH_SCENES.between,
  /** Chair near the TV (6.0, 0.9) and chair near the door (1.0, 4.4; the door is at about (0, 4.25)); both far enough apart to be unambiguous. */
  living2: {
    name: 'living2', room: { w: 7, d: 5 },
    items: [
      { id: 'tv-1', product: 'tv', x: 6.8, z: 2.5, rotationY: -H },
      { id: 'sofa-1', product: 'sofa', x: 1.3, z: 2.5, rotationY: H },
      { id: 'table-1', product: 'table', x: 4.2, z: 2.5, rotationY: H },
      { id: 'chair-1', product: 'chair', x: 6.0, z: 0.9, rotationY: 0 },
      { id: 'chair-2', product: 'chair', x: 1.0, z: 4.4, rotationY: Math.PI },
    ],
  },
};
export type SceneKey = keyof typeof SCENE_SPECS;
export { PRODUCTS };

// -- vocabulary -------------------------------------------------------------------------------------------------------------------------
export type Kind = 'closer' | 'farther' | 'near' | 'distance' | 'displacement' | 'between';
export type Amount = 'slight' | 'little' | 'default' | 'significant';
export type Direction = 'left' | 'right' | 'forward' | 'backward' | 'north' | 'south' | 'east' | 'west' | 'toward' | 'away';
export type Frame = 'view' | 'world' | 'reference';
const VIEW = ['left', 'right', 'forward', 'backward'], WORLD = ['north', 'south', 'east', 'west'];
export const frameOfDirection = (d: string): Frame => (VIEW.includes(d) ? 'view' : WORLD.includes(d) ? 'world' : 'reference');

/** What a correct relations answer says about the moved item. `undefined` field = not scored; `null` = must be absent (amount: absent or `default`). */
export type DestExpect =
  | { mode: 'clause'; kind: Kind; amount?: Amount | Amount[] | null; direction?: Direction; frame?: Frame; distanceM?: number; ref?: string | null; otherRef?: string; exclusive?: boolean }
  | { mode: 'forbid'; kinds: Kind[] };

export interface ChatExpect {
  /** `targeted-move` = propose_rearrange with moveTargets/moveItemIds; `no-move` = no such call. */
  classification: 'targeted-move' | 'no-move';
  /** Item ids the resolved moveTargets must name (as a set). */
  targets?: string[];
  /** The resolved reference item id; an array = any of; `null` = none may be given. Undefined = not scored. */
  reference?: string | string[] | null;
  /** S1.2.1: the two references of a between request (as a set), resolved through `moveReferences`. */
  references?: [string, string];
  /** Each group must be matched by at least one of its (case-insensitive) regex sources in the tool's `note`. */
  noteMust?: string[][];
  /**
   * S1.4: the CANONICAL destination the tool must resolve from the model's `destination` slots (engine clauses, real item ids; `between` is
   * symmetric, amount absent == 'default'). `null` = the request is not expressible as a clause (a zone, a corner): the model must omit
   * `destination` (the arrangement step reads the note). Undefined = not scored.
   */
  destination?: ExpectedClause[] | null;
}
/** A canonical clause as scored (engine spelling; ids are scene item ids). */
export interface ExpectedClause { kind: Kind; referenceId?: string; otherReferenceId?: string; amount?: Amount; direction?: Direction; frame?: Frame; distanceM?: number }
/** The flat slot clause the chat tool takes (`ref1` / `ref2` = the first / second moveReference). */
export interface SlotClause { kind: Kind; ref?: 'ref1' | 'ref2'; otherRef?: 'ref2'; amount?: Amount; direction?: Direction; frame?: Frame; distanceM?: number }

interface CaseBase { id: string; topic: string; scene: SceneKey; brief: Record<Lang, string> }
export interface ChatCase extends CaseBase {
  stage: 'chat';
  expect: ChatExpect;
  /** What a correct tool input looks like (the check mode's scripted model answer); `designId` is added by the harness. */
  script: Record<Lang, { moveTargets: { category: string; selector: string }[]; moveReference?: { category: string; selector: string }; /** S1.2.1: both references of a between request. */ moveReferences?: { category: string; selector: string }[]; /** S1.4: the structured destination slots (omitted for a request `destination` cannot say). */ destination?: SlotClause[]; note: string }>;
}
export interface RelationsCase extends CaseBase {
  stage: 'relations';
  moved: string;
  /** Server-resolved reference item id (`moveReferenceItemId`), as the chat step would have produced it. */
  reference?: string;
  /** S1.2.1: the two server-resolved references of a between request (`moveReferenceItemIds`); replaces `reference`. */
  references?: [string, string];
  /** Camera heading in radians for view-relative moves. Passed to the pipeline input only when the pipeline accepts it (W1's schema). */
  viewHeadingRad?: number;
  expect: DestExpect;
}
export type EvalCase = ChatCase | RelationsCase;

/**
 * The 12 representative topics. SPLIT (24 paid requests = 12 topics x TR + EN, one request each):
 *   chat (4 topics = 8 requests): closer, explicit 1,5 m, between two objects, centre in a zone. Chosen because their risk is in
 *     classification and in naming the right item by selector (nearest_tv / nearest_door / other / only), and, for 1,5 m and between,
 *     in the note keeping the number and both references.
 *   relations (8 topics = 16 requests): a little closer, very slightly closer, much farther, 10 cm toward, 20 cm left (view),
 *     a bit north (world), negated closer, explicit near that must not become closer. Chosen because their risk is in the parameters.
 * Flip `stage` on a case only together with giving it that stage's expectation fields.
 */
export const CASES: EvalCase[] = [
  {
    id: 'chat-closer', stage: 'chat', topic: 'closer (unqualified), selector nearest_tv', scene: 'living2',
    brief: { tr: 'TV\'ye en yakın berjeri kanepeye yaklaştır.', en: 'Move the armchair nearest the TV closer to the sofa.' },
    expect: { classification: 'targeted-move', targets: ['chair-1'], reference: 'sofa-1', noteMust: [['yaklaş|closer|near']], destination: [{ kind: 'closer', referenceId: 'sofa-1' }] },
    script: {
      tr: { moveTargets: [{ category: 'berjer', selector: 'nearest_tv' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'TV\'ye en yakın berjeri kanepeye yaklaştır', destination: [{ kind: 'closer', ref: 'ref1' }] },
      en: { moveTargets: [{ category: 'berjer', selector: 'nearest_tv' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'Move the armchair nearest the TV closer to the sofa', destination: [{ kind: 'closer', ref: 'ref1' }] },
    },
  },
  {
    id: 'chat-distance-1.5m', stage: 'chat', topic: 'explicit 1.5 m, selector nearest_door', scene: 'living2',
    brief: { tr: 'Kapıya en yakın berjeri kanepeden 1,5 metre uzağa koy.', en: 'Put the armchair nearest the door 1.5 metres away from the sofa.' },
    expect: { classification: 'targeted-move', targets: ['chair-2'], reference: 'sofa-1', noteMust: [['1[.,]5|150\\s*cm']], destination: [{ kind: 'distance', referenceId: 'sofa-1', distanceM: 1.5 }] },
    script: {
      tr: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'kapıya yakın berjeri kanepeden 1,5 m uzağa koy', destination: [{ kind: 'distance', ref: 'ref1', distanceM: 1.5 }] },
      en: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'armchair nearest the door 1.5 m away from the sofa', destination: [{ kind: 'distance', ref: 'ref1', distanceM: 1.5 }] },
    },
  },
  {
    id: 'chat-between', stage: 'chat', topic: 'between two objects', scene: 'between',
    brief: { tr: 'Lambaderi kanepe ile berjerin arasına koy.', en: 'Put the floor lamp between the sofa and the armchair.' },
    expect: { classification: 'targeted-move', targets: ['lamp-1'], references: ['sofa-1', 'chair-1'], noteMust: [['kanepe|sofa|couch'], ['berjer|armchair|chair']], destination: [{ kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'chair-1' }] },
    script: {
      tr: { moveTargets: [{ category: 'lambader', selector: 'only' }], moveReferences: [{ category: 'kanepe', selector: 'only' }, { category: 'berjer', selector: 'only' }], note: 'lambaderi kanepe ile berjerin arasına koy', destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
      en: { moveTargets: [{ category: 'lambader', selector: 'only' }], moveReferences: [{ category: 'kanepe', selector: 'only' }, { category: 'berjer', selector: 'only' }], note: 'floor lamp between the sofa and the armchair', destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
    },
  },
  {
    id: 'chat-zone-centre', stage: 'chat', topic: 'centre in a zone', scene: 'living',
    brief: { tr: 'Sehpayı odanın sağ tarafının ortasına al.', en: 'Put the coffee table in the middle of the right half of the room.' },
    expect: { classification: 'targeted-move', targets: ['table-1'], reference: null, noteMust: [['sağ|right|east']], destination: null },
    script: {
      tr: { moveTargets: [{ category: 'sehpa', selector: 'only' }], note: 'sehpayı odanın sağ tarafının ortasına al' },
      en: { moveTargets: [{ category: 'sehpa', selector: 'only' }], note: 'coffee table in the middle of the right half of the room' },
    },
  },
  {
    id: 'rel-closer-little', stage: 'relations', topic: 'a little closer', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesine biraz yaklaştır.', en: 'Move the coffee table a little closer to the TV unit.' },
    expect: { mode: 'clause', kind: 'closer', amount: 'little', ref: 'tv-1', exclusive: true },
  },
  {
    id: 'rel-closer-slight', stage: 'relations', topic: 'very slightly closer', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesine çok az yaklaştır.', en: 'Move the coffee table very slightly closer to the TV unit.' },
    expect: { mode: 'clause', kind: 'closer', amount: 'slight', ref: 'tv-1', exclusive: true },
  },
  {
    id: 'rel-farther-much', stage: 'relations', topic: 'much farther', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesinden epey uzaklaştır.', en: 'Move the coffee table much farther from the TV unit.' },
    expect: { mode: 'clause', kind: 'farther', amount: 'significant', ref: 'tv-1', exclusive: true },
  },
  {
    id: 'rel-displace-toward-10cm', stage: 'relations', topic: '10 cm toward the reference', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesine doğru 10 cm kaydır.', en: 'Move the coffee table 10 cm toward the TV unit.' },
    expect: { mode: 'clause', kind: 'displacement', direction: 'toward', frame: 'reference', distanceM: 0.1, amount: null, ref: 'tv-1', exclusive: true },
  },
  {
    id: 'rel-displace-left-20cm', stage: 'relations', topic: 'view-relative left 20 cm', scene: 'living', moved: 'table-1', viewHeadingRad: Math.PI / 2,
    brief: { tr: 'Sehpayı sola 20 cm kaydır.', en: 'Move the coffee table 20 cm to the left.' },
    expect: { mode: 'clause', kind: 'displacement', direction: 'left', frame: 'view', distanceM: 0.2, amount: null, ref: null, exclusive: true },
  },
  {
    id: 'rel-displace-north', stage: 'relations', topic: 'world compass north, vague amount', scene: 'living', moved: 'table-1',
    brief: { tr: 'Sehpayı biraz kuzeye kaydır.', en: 'Move the coffee table a little to the north.' },
    expect: { mode: 'clause', kind: 'displacement', direction: 'north', frame: 'world', amount: 'little', ref: null, exclusive: true },
  },
  {
    id: 'rel-negated-closer', stage: 'relations', topic: 'negated closer', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesine yaklaştırma, olduğu yerde kalsın.', en: 'Don\'t move the coffee table closer to the TV unit; leave it where it is.' },
    expect: { mode: 'forbid', kinds: ['closer'] },
  },
  {
    id: 'rel-near-explicit', stage: 'relations', topic: 'explicit near (must not be overridden by closer)', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesinin yanına al.', en: 'Put the coffee table next to the TV unit.' },
    expect: { mode: 'clause', kind: 'near', ref: 'tv-1', exclusive: true },
  },
];

export const CHAT_CASES = CASES.filter((c): c is ChatCase => c.stage === 'chat');
export const RELATIONS_CASES = CASES.filter((c): c is RelationsCase => c.stage === 'relations');
export const MAX_PAID_REQUESTS = 24;
export const HARD_CAP_USD = 1.0;
export interface PlanItem { key: string; case: EvalCase; lang: Lang }
export const planOf = (): PlanItem[] => CASES.flatMap((c) => LANGS.map((lang) => ({ key: `${c.id}:${lang}`, case: c, lang })));

// -- held-out set (S1.2.1) --------------------------------------------------------------------------------------------------------------
/*
 * A SEPARATE follow-up evaluation (`EVAL_PHASE=heldout`): unseen paraphrases, long negation scope, between with two references and numeric
 * movements, written after the first live run and never used to tune the prompt or the code. 12 paid requests at most (one language per
 * case, 5 chat + 7 relations), USD 0.50 at most, its own ledger (`ledger-heldout.json`, `runs-heldout.jsonl`, `summary-heldout.md`) so the
 * baseline ledger is untouched. Every case has both briefs; `HELDOUT_PLAN` says which one is paid for. A timed-out request is NOT retried
 * (the cap leaves no spare request); it is reported as an error, like the baseline's.
 */
const MOVEMENT_KINDS: Kind[] = ['closer', 'farther', 'near', 'distance', 'displacement', 'between'];
export const HELDOUT_CASES: EvalCase[] = [
  {
    id: 'ho-chat-between-tr', stage: 'chat', topic: 'between two objects (TR paraphrase "arasında kalacak şekilde")', scene: 'between',
    brief: { tr: 'Kanepe ile berjerin arasında kalacak şekilde lambaderi yerleştir.', en: 'Arrange the floor lamp so that it sits between the sofa and the armchair.' },
    expect: { classification: 'targeted-move', targets: ['lamp-1'], references: ['sofa-1', 'chair-1'], noteMust: [['kanepe|sofa'], ['berjer|armchair']], destination: [{ kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'chair-1' }] },
    script: {
      tr: { moveTargets: [{ category: 'lambader', selector: 'only' }], moveReferences: [{ category: 'kanepe', selector: 'only' }, { category: 'berjer', selector: 'only' }], note: 'lambaderi kanepe ile berjerin arasında kalacak şekilde yerleştir', destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
      en: { moveTargets: [{ category: 'lambader', selector: 'only' }], moveReferences: [{ category: 'kanepe', selector: 'only' }, { category: 'berjer', selector: 'only' }], note: 'floor lamp between the sofa and the armchair', destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
    },
  },
  {
    id: 'ho-chat-between-en', stage: 'chat', topic: 'between two objects (EN long phrasing)', scene: 'between',
    brief: { tr: 'Lambaderin kanepe ile berjerin tam arasında bir yerde durmasını istiyorum.', en: 'I would like the floor lamp to stand somewhere between the armchair and the sofa, please.' },
    expect: { classification: 'targeted-move', targets: ['lamp-1'], references: ['sofa-1', 'chair-1'], noteMust: [['kanepe|sofa'], ['berjer|armchair']], destination: [{ kind: 'between', referenceId: 'chair-1', otherReferenceId: 'sofa-1' }] },
    script: {
      tr: { moveTargets: [{ category: 'lambader', selector: 'only' }], moveReferences: [{ category: 'berjer', selector: 'only' }, { category: 'kanepe', selector: 'only' }], note: 'lambader kanepe ile berjerin arasında', destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
      en: { moveTargets: [{ category: 'lambader', selector: 'only' }], moveReferences: [{ category: 'berjer', selector: 'only' }, { category: 'kanepe', selector: 'only' }], note: 'floor lamp between the armchair and the sofa', destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
    },
  },
  {
    id: 'ho-chat-numeric-en', stage: 'chat', topic: 'explicit 80 centimetres, selector nearest_tv', scene: 'living2',
    brief: { tr: 'TV\'ye en yakın berjeri kanepeden 80 santim uzağa çek.', en: 'Pull the armchair nearest the TV about 80 centimetres away from the sofa.' },
    expect: { classification: 'targeted-move', targets: ['chair-1'], reference: 'sofa-1', noteMust: [['80\\s*(cm|centim|santim)']], destination: [{ kind: 'distance', referenceId: 'sofa-1', distanceM: 0.8 }] },
    script: {
      tr: { moveTargets: [{ category: 'berjer', selector: 'nearest_tv' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'TV\'ye yakın berjeri kanepeden 80 santim uzağa çek', destination: [{ kind: 'distance', ref: 'ref1', distanceM: 0.8 }] },
      en: { moveTargets: [{ category: 'berjer', selector: 'nearest_tv' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'armchair nearest the TV 80 centimetres away from the sofa', destination: [{ kind: 'distance', ref: 'ref1', distanceM: 0.8 }] },
    },
  },
  {
    id: 'ho-chat-numeric-tr', stage: 'chat', topic: 'explicit 0,9 m with decimal comma, selector nearest_door', scene: 'living2',
    brief: { tr: 'Kapıya en yakın berjeri kanepeye 0,9 m mesafede olacak şekilde yerleştir.', en: 'Place the armchair nearest the door 0.9 m from the sofa.' },
    expect: { classification: 'targeted-move', targets: ['chair-2'], reference: 'sofa-1', noteMust: [['0[.,]9|90\\s*(cm|santim)']], destination: [{ kind: 'distance', referenceId: 'sofa-1', distanceM: 0.9 }] },
    script: {
      tr: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'kapıya yakın berjeri kanepeye 0,9 m mesafede yerleştir', destination: [{ kind: 'distance', ref: 'ref1', distanceM: 0.9 }] },
      en: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'armchair nearest the door 0.9 m from the sofa', destination: [{ kind: 'distance', ref: 'ref1', distanceM: 0.9 }] },
    },
  },
  {
    id: 'ho-chat-other-tr', stage: 'chat', topic: 'reference "the other armchair" (selector other), selector nearest_door', scene: 'living2',
    brief: { tr: 'Kapının yanındaki berjeri diğer berjerin yanına çek.', en: 'Bring the armchair by the door over next to the other armchair.' },
    expect: { classification: 'targeted-move', targets: ['chair-2'], reference: 'chair-1', noteMust: [['yan|next|beside|near']], destination: [{ kind: 'near', referenceId: 'chair-1' }] },
    script: {
      tr: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: { category: 'berjer', selector: 'other' }, note: 'kapıdaki berjeri diğer berjerin yanına çek', destination: [{ kind: 'near', ref: 'ref1' }] },
      en: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: { category: 'berjer', selector: 'other' }, note: 'armchair by the door next to the other armchair', destination: [{ kind: 'near', ref: 'ref1' }] },
    },
  },
  {
    id: 'ho-rel-slight-tr', stage: 'relations', topic: 'unseen paraphrase "azıcık yaklaştırır mısın" (slight)', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesine azıcık yaklaştırır mısın?', en: 'Could you bring the coffee table a tiny bit closer to the TV unit?' },
    expect: { mode: 'clause', kind: 'closer', amount: 'slight', ref: 'tv-1', exclusive: true },
  },
  {
    id: 'ho-rel-significant-en', stage: 'relations', topic: 'unseen paraphrase "a lot farther" (significant)', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesinden iyice uzaklaştır.', en: 'Shove the coffee table a lot farther away from the TV unit.' },
    expect: { mode: 'clause', kind: 'farther', amount: 'significant', ref: 'tv-1', exclusive: true },
  },
  {
    id: 'ho-rel-mm-en', stage: 'relations', topic: '150 mm toward the reference (unit conversion)', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesine doğru 150 mm kaydır.', en: 'Slide the coffee table 150 mm toward the TV unit.' },
    expect: { mode: 'clause', kind: 'displacement', direction: 'toward', frame: 'reference', distanceM: 0.15, amount: null, ref: 'tv-1', exclusive: true },
  },
  {
    id: 'ho-rel-comma-tr', stage: 'relations', topic: '0,25 m north with decimal comma', scene: 'living', moved: 'table-1',
    brief: { tr: 'Sehpayı kuzeye doğru 0,25 m kaydır.', en: 'Move the coffee table 0.25 m to the north.' },
    expect: { mode: 'clause', kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.25, amount: null, ref: null, exclusive: true },
  },
  {
    id: 'ho-rel-negation-en', stage: 'relations', topic: 'long negation scope (EN): negator far from "closer"', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpayı TV ünitesine yaklaştırabilirdin ama lütfen yapma, tam olduğu yerde dursun.', en: 'I know you could move the coffee table closer to the TV unit, but please do not do that, I want it to stay exactly where it is.' },
    expect: { mode: 'forbid', kinds: MOVEMENT_KINDS },
  },
  {
    id: 'ho-rel-negation-tr', stage: 'relations', topic: 'long negation scope (TR): "yaklaştırmanı istemiyorum"', scene: 'living', moved: 'table-1', reference: 'tv-1',
    brief: { tr: 'Sehpanın TV ünitesine doğru, en küçük miktarda bile olsa, yaklaştırılmasını istemiyorum; olduğu gibi kalsın.', en: 'I do not want the coffee table moved toward the TV unit, not even the smallest amount; leave it as it is.' },
    expect: { mode: 'forbid', kinds: MOVEMENT_KINDS },
  },
  {
    id: 'ho-rel-between-en', stage: 'relations', topic: 'between two references (two fixed aliases)', scene: 'living', moved: 'table-1', references: ['sofa-1', 'tv-1'],
    brief: { tr: 'Sehpayı kanepe ile TV ünitesinin tam arasına al.', en: 'Put the coffee table midway between the sofa and the TV unit.' },
    expect: { mode: 'clause', kind: 'between', ref: 'sofa-1', otherRef: 'tv-1', exclusive: true },
  },
];
export const HELDOUT_MAX_REQUESTS = 12;
export const HELDOUT_CAP_USD = 0.5;
/** Which language of each held-out case is paid for (one request per case): 12 requests = 6 TR + 6 EN. */
export const HELDOUT_PLAN: readonly (readonly [string, Lang])[] = [
  ['ho-chat-between-tr', 'tr'], ['ho-chat-between-en', 'en'], ['ho-chat-numeric-en', 'en'], ['ho-chat-numeric-tr', 'tr'], ['ho-chat-other-tr', 'tr'],
  ['ho-rel-slight-tr', 'tr'], ['ho-rel-significant-en', 'en'], ['ho-rel-mm-en', 'en'], ['ho-rel-comma-tr', 'tr'], ['ho-rel-negation-en', 'en'], ['ho-rel-negation-tr', 'tr'],
  ['ho-rel-between-en', 'en'],
];
export const heldoutPlanOf = (): PlanItem[] => HELDOUT_PLAN.map(([id, lang]) => ({ key: `${id}:${lang}`, case: HELDOUT_CASES.find((c) => c.id === id)!, lang }));

// -- relations scoring ------------------------------------------------------------------------------------------------------------------
export interface Clause { kind: string; referenceId?: string; otherReferenceId?: string; amount?: string; direction?: string; frame?: string; distanceM?: number }
export interface FieldScores { fields: Record<string, 0 | 1>; applicable: number; score: number; exact: boolean; misses: string[] }
const dropNulls = (o: unknown): Record<string, unknown> =>
  o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) : {};
const tally = (fields: Record<string, 0 | 1>): FieldScores => {
  const names = Object.keys(fields), ok = names.filter((n) => fields[n] === 1);
  return { fields, applicable: names.length, score: names.length ? ok.length / names.length : 1, exact: names.length > 0 && ok.length === names.length, misses: names.filter((n) => fields[n] !== 1) };
};
const one = (b: boolean): 0 | 1 => (b ? 1 : 0);

/** The moved item's relation from the raw answer: objects for the same item merged first-wins per field; destination clauses with aliases translated to item ids. */
export function clausesFromAnswer(json: unknown, movedAlias: string, idOfAlias: ReadonlyMap<string, string>): { clauses: Clause[]; otherKeys: string[]; unknownAliases: number } {
  const merged: Record<string, unknown> = {};
  for (const r of ((json as { relations?: unknown[] } | null)?.relations ?? [])) {
    const d = dropNulls(r);
    if (d.item !== movedAlias) continue;
    for (const [k, v] of Object.entries(d)) if (merged[k] === undefined) merged[k] = v;
  }
  let unknownAliases = 0;
  const id = (a: unknown): string | undefined => {
    if (typeof a !== 'string') return undefined;
    const known = idOfAlias.get(a);
    if (!known) unknownAliases++;
    return known ?? a;
  };
  const clauses = (Array.isArray(merged.destination) ? merged.destination : []).map((raw): Clause => {
    const c = dropNulls(raw);
    const direction = typeof c.direction === 'string' ? c.direction : undefined;
    const frame = typeof c.frame === 'string' ? c.frame : direction ? frameOfDirection(direction) : undefined;
    return {
      kind: String(c.kind), ...(c.referenceId !== undefined ? { referenceId: id(c.referenceId)! } : {}), ...(c.otherReferenceId !== undefined ? { otherReferenceId: id(c.otherReferenceId)! } : {}),
      ...(typeof c.amount === 'string' ? { amount: c.amount } : {}), ...(direction ? { direction } : {}), ...(frame ? { frame } : {}), ...(typeof c.distanceM === 'number' ? { distanceM: c.distanceM } : {}),
    };
  });
  return { clauses, otherKeys: Object.keys(merged).filter((k) => k !== 'item' && k !== 'destination').sort(), unknownAliases };
}

export function scoreRelations(expect: DestExpect, clauses: readonly Clause[]): FieldScores {
  if (expect.mode === 'forbid') return tally({ noForbiddenKind: one(!clauses.some((c) => expect.kinds.includes(c.kind as Kind))) });
  const primary = clauses.find((c) => c.kind === expect.kind) ?? clauses[0];
  const fields: Record<string, 0 | 1> = { kind: one(clauses.some((c) => c.kind === expect.kind)) };
  if (expect.amount !== undefined) {
    const a = primary?.amount;
    fields.amount = one(expect.amount === null ? a === undefined || a === 'default' : Array.isArray(expect.amount) ? !!a && expect.amount.includes(a as Amount) : a === expect.amount);
  }
  if (expect.direction !== undefined) fields.direction = one(primary?.direction === expect.direction);
  if (expect.frame !== undefined) fields.frame = one(primary?.frame === expect.frame);
  if (expect.distanceM !== undefined) fields.distanceM = one(primary?.distanceM !== undefined && Math.abs(primary.distanceM - expect.distanceM) <= 0.005);
  if (expect.kind === 'between' && expect.ref && expect.otherRef) {
    // S1.2.1: "between A and B" is symmetric: the two references as a set.
    fields.references = one(!!primary && [primary.referenceId, primary.otherReferenceId].sort().join('|') === [expect.ref, expect.otherRef].sort().join('|'));
  } else {
    if (expect.ref !== undefined) fields.referenceId = one(expect.ref === null ? primary?.referenceId === undefined : primary?.referenceId === expect.ref);
    if (expect.otherRef !== undefined) fields.otherReferenceId = one(primary?.otherReferenceId === expect.otherRef);
  }
  if (expect.exclusive) fields.noExtraClauses = one(clauses.length === 1);
  return tally(fields);
}

/** The scripted "good" model answer for a relations case (aliases: `movedAlias` for the moved item, `aliasOfId` for fixed items). */
export function goodRelation(c: RelationsCase, movedAlias: string, aliasOfId: (id: string) => string | undefined): { item: string; destination?: Record<string, unknown>[] } {
  const e = c.expect;
  if (e.mode === 'forbid') return { item: movedAlias };
  const clause: Record<string, unknown> = { kind: e.kind };
  if (e.ref) clause.referenceId = aliasOfId(e.ref);
  if (e.otherRef) clause.otherReferenceId = aliasOfId(e.otherRef);
  if (e.distanceM !== undefined) clause.distanceM = e.distanceM;
  if (e.direction) clause.direction = e.direction;
  if (e.frame) clause.frame = e.frame;
  const amount = Array.isArray(e.amount) ? e.amount[0] : e.amount;
  if (amount) clause.amount = amount;
  return { item: movedAlias, destination: [clause] };
}

/** A wrong answer per failure mode; each must lower the score of the named field(s). */
export function badRelation(c: RelationsCase, movedAlias: string, aliasOfId: (id: string) => string | undefined): { item: string; destination: Record<string, unknown>[] } {
  const e = c.expect;
  const any = aliasOfId(c.reference ?? 'tv-1') ?? aliasOfId('tv-1')!;
  if (e.mode === 'forbid') return { item: movedAlias, destination: [{ kind: 'closer', referenceId: any }] };
  // Wrong kind, with a bogus reference: fails kind and (where scored) every parameter.
  return { item: movedAlias, destination: [{ kind: e.kind === 'closer' ? 'farther' : 'closer', referenceId: any }, { kind: 'near', referenceId: any }] };
}

// -- chat scoring -----------------------------------------------------------------------------------------------------------------------
export interface ChatObservation {
  /** Tool names the model called in its one response, in order. */
  toolNames: string[];
  /** The propose_rearrange call (first one), if any: raw input as the model sent it. */
  rearrange?: { moveTargets?: unknown; moveReference?: unknown; moveReferences?: unknown; moveItemIds?: unknown; /** S1.4: the model's destination slots, as sent. */ destination?: unknown; note?: string };
  /** Result of running that call through the real ChatDesignTools.execute (target-resolver included). */
  exec?: { ok: boolean; error?: string; moveItemIds?: string[]; moveReferenceItemId?: string; moveReferenceItemIds?: string[]; note?: string; /** S1.4: the card's canonicalDestination (resolved ids). */ canonicalDestination?: Clause[]; userRequest?: string };
}

/** The tool input a chat script stands for (`designId` is added by the harness). */
export function scriptInput(s: ChatCase['script'][Lang]): Record<string, unknown> {
  return { moveTargets: s.moveTargets, ...(s.moveReferences ? { moveReferences: s.moveReferences } : s.moveReference ? { moveReference: s.moveReference } : {}), ...(s.destination ? { destination: s.destination } : {}), note: s.note };
}

/** S1.4: does the resolved canonical destination equal the expected one? Order-free, `between` symmetric, distance +-5 mm, absent amount == 'default'. */
export function sameDestination(expected: readonly ExpectedClause[], actual: readonly Clause[]): boolean {
  if (expected.length !== actual.length) return false;
  const amountOf = (a: string | undefined) => (a === undefined ? 'default' : a);
  const matches = (e: ExpectedClause, a: Clause) => {
    if (e.kind !== a.kind) return false;
    if (e.kind === 'between') return [e.referenceId, e.otherReferenceId].sort().join('|') === [a.referenceId, a.otherReferenceId].sort().join('|');
    if (e.referenceId !== a.referenceId || (e.otherReferenceId ?? undefined) !== (a.otherReferenceId ?? undefined)) return false;
    if (amountOf(e.amount) !== amountOf(a.amount) || e.direction !== a.direction) return false;
    if ((e.frame ?? (e.direction ? frameOfDirection(e.direction) : undefined)) !== a.frame) return false;
    return e.distanceM === undefined ? a.distanceM === undefined : a.distanceM !== undefined && Math.abs(a.distanceM - e.distanceM) <= 0.005;
  };
  const left = [...actual];
  for (const e of expected) { const at = left.findIndex((a) => matches(e, a)); if (at < 0) return false; left.splice(at, 1); }
  return true;
}

export function scoreChat(expect: ChatExpect, obs: ChatObservation): FieldScores & { readFirst: boolean } {
  const hasMove = !!obs.rearrange && (!!obs.rearrange.moveTargets || !!obs.rearrange.moveItemIds);
  const onlyRead = obs.toolNames.length > 0 && obs.toolNames.every((n) => n === 'get_my_design' || n === 'get_my_rooms');
  const fields: Record<string, 0 | 1> = { classification: one(expect.classification === 'targeted-move' ? hasMove : !hasMove && !obs.toolNames.some((n) => n.startsWith('propose_'))) };
  if (expect.classification === 'targeted-move') {
    const ids = obs.exec?.ok ? obs.exec.moveItemIds ?? [] : [];
    if (expect.targets) fields.targets = one(ids.length === expect.targets.length && expect.targets.every((t) => ids.includes(t)));
    if (expect.reference !== undefined) {
      const ref = obs.exec?.ok ? obs.exec.moveReferenceItemId : undefined;
      fields.reference = one(expect.reference === null ? ref === undefined : Array.isArray(expect.reference) ? !!ref && expect.reference.includes(ref) : ref === expect.reference);
    }
    if (expect.references) {
      const refs = obs.exec?.ok ? obs.exec.moveReferenceItemIds ?? [] : [];
      fields.references = one(refs.length === expect.references.length && expect.references.every((r) => refs.includes(r)));
    }
    if (expect.destination !== undefined) {
      const resolved = obs.exec?.ok ? obs.exec.canonicalDestination : undefined;
      // null: not expressible as a clause, so the model must leave `destination` out (an extra clause would execute something the user did not ask for).
      fields.destination = one(expect.destination === null ? obs.exec?.ok === true && !resolved : !!resolved && sameDestination(expect.destination, resolved));
    }
    if (expect.noteMust) {
      const note = (obs.exec?.note ?? obs.rearrange?.note ?? '').toLowerCase();
      fields.note = one(expect.noteMust.every((group) => group.some((src) => new RegExp(src, 'i').test(note))));
    }
  }
  return { ...tally(fields), readFirst: onlyRead && !hasMove };
}

// -- aggregation ------------------------------------------------------------------------------------------------------------------------
export interface RunRecord {
  key: string; caseId: string; lang: Lang; stage: Stage; topic: string;
  model: string | null; costUsd: number; latencyMs: number | null;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  fields: Record<string, 0 | 1>; applicable: number; score: number; exact: boolean; misses: string[];
  error?: string; paid: boolean; [extra: string]: unknown;
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pct = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!; };
const f = (n: number | null, d = 3) => (n === null ? '-' : n.toFixed(d));
const rate = (n: number | null) => (n === null ? '-' : `${(n * 100).toFixed(0)}%`);

/** Latest record per (case, lang); a record with an error and no fields still counts as a failed case (score 0). */
export function latest(records: readonly RunRecord[]): RunRecord[] {
  const byKey = new Map<string, RunRecord>();
  for (const r of records) byKey.set(r.key, r);
  return [...byKey.values()];
}

export function fieldTable(records: readonly RunRecord[]): { field: string; stage: Stage; n: number; accuracy: number }[] {
  const acc = new Map<string, { stage: Stage; field: string; ok: number; n: number }>();
  for (const r of records) for (const [name, v] of Object.entries(r.fields)) {
    const k = `${r.stage}/${name}`;
    const a = acc.get(k) ?? { stage: r.stage, field: name, ok: 0, n: 0 };
    a.ok += v; a.n++; acc.set(k, a);
  }
  return [...acc.values()].map((a) => ({ field: a.field, stage: a.stage, n: a.n, accuracy: a.ok / a.n })).sort((x, y) => x.stage.localeCompare(y.stage) || x.field.localeCompare(y.field));
}

export function summaryMarkdown(all: readonly RunRecord[], meta: { phase: string; models: string[]; flags: Record<string, string | undefined>; cumulative?: { calls: number; usd: number } }): string {
  const rs = latest(all);
  const paid = rs.filter((r) => r.paid);
  const byStage = (s: Stage) => rs.filter((r) => r.stage === s);
  const lines: string[] = [
    '# RenodaIntent semantic evaluation', '',
    `phase: ${meta.phase}; records: ${rs.length}; paid requests in this file: ${paid.length}${meta.cumulative ? `; cumulative ledger: ${meta.cumulative.calls} calls, ${meta.cumulative.usd.toFixed(4)} USD` : ''}`,
    `models: ${meta.models.join(', ') || '-'}; flags: ${Object.entries(meta.flags).map(([k, v]) => `${k}=${v ?? 'unset'}`).join(' ')}`, '',
    '## Overall', '', '| stage | cases | exact | mean field score | cost USD | latency p50 / p95 ms |', '|---|---|---|---|---|---|',
    ...(['chat', 'relations'] as Stage[]).map((s) => {
      const x = byStage(s), lat = x.flatMap((r) => (r.latencyMs === null ? [] : [r.latencyMs]));
      return `| ${s} | ${x.length} | ${rate(mean(x.map((r) => (r.exact ? 1 : 0))))} | ${f(mean(x.map((r) => r.score)))} | ${f(x.reduce((n, r) => n + r.costUsd, 0), 4)} | ${f(pct(lat, 0.5), 0)} / ${f(pct(lat, 0.95), 0)} |`;
    }),
    `| all | ${rs.length} | ${rate(mean(rs.map((r) => (r.exact ? 1 : 0))))} | ${f(mean(rs.map((r) => r.score)))} | ${f(rs.reduce((n, r) => n + r.costUsd, 0), 4)} | |`,
    '', '## By language', '', '| lang | cases | exact | mean field score |', '|---|---|---|---|',
    ...LANGS.map((l) => { const x = rs.filter((r) => r.lang === l); return `| ${l} | ${x.length} | ${rate(mean(x.map((r) => (r.exact ? 1 : 0))))} | ${f(mean(x.map((r) => r.score)))} |`; }),
    '', '## Per field', '', '| stage | field | n | accuracy |', '|---|---|---|---|',
    ...fieldTable(rs).map((t) => `| ${t.stage} | ${t.field} | ${t.n} | ${rate(t.accuracy)} |`),
    '', '## Per case', '', '| case | lang | stage | exact | score | misses | in/out/cacheR tokens | USD | ms | note |', '|---|---|---|---|---|---|---|---|---|---|',
    ...rs.map((r) => `| ${r.caseId} | ${r.lang} | ${r.stage} | ${r.exact ? 'yes' : 'NO'} | ${f(r.score, 2)} | ${r.misses.join(', ') || '-'} | ${r.tokens.input}/${r.tokens.output}/${r.tokens.cacheRead} | ${f(r.costUsd, 4)} | ${r.latencyMs ?? '-'} | ${r.error ?? ''} |`),
    '',
  ];
  return lines.join('\n');
}
