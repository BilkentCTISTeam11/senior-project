import { z } from 'zod';
import { mean } from './aggregate';
import { seededShuffle, seedOf, sha256 } from './hash';

/**
 * The optional quality judge, pure part (AI-07 "Optional quality judge"). The judge itself is never run by the harness and never
 * calls a provider: Claude Code subagents on Sonnet read the exported renderings, driven by the orchestrator session. Judge
 * numbers never feed `score`; they are a second column and a veto on the validation gate.
 */
export const RUBRIC_VERSION = 'rubric.v1';
export const ISSUES = ['BLOCKS_DOOR', 'FLOATING_ITEM', 'CRAMPED', 'WRONG_STYLE', 'MISSING_ESSENTIAL', 'ODD_PRICE_BALANCE', 'UNLIT', 'NONE'] as const;
export type Issue = (typeof ISSUES)[number];

const Score = z.number().int().min(1).max(5);
export const JudgeScoreSchema = z.object({
  id: z.string().regex(/^j[0-9a-f]{8}$/),
  styleCoherence: Score,
  placementSense: Score,
  briefFidelity: Score,
  overall: Score,
  issues: z.array(z.enum(ISSUES)).min(1).max(8),
  comment: z.string().max(140),
}).strict();
export type JudgeScore = z.infer<typeof JudgeScoreSchema>;

/** One output file per batch; an invalid file is rejected, never repaired. */
export const JudgeBatchOutputSchema = z.object({ batch: z.string().regex(/^batch-\d{2}$/), scores: z.array(JudgeScoreSchema).min(1).max(40) }).strict();
export type JudgeBatchOutput = z.infer<typeof JudgeBatchOutputSchema>;

export const SCORE_KEYS = ['styleCoherence', 'placementSense', 'briefFidelity', 'overall'] as const;

export const RUBRIC_MD = `# Rubric ${RUBRIC_VERSION}

You grade interior-design proposals for a Turkish furniture marketplace. Each file in your batch is ONE proposal rendered as plain
text: the customer's brief, the price band, the room (size, openings), the finishes, a coarse top-down grid (north is up, one
character is 0.3 m, letters are the first letter of the item category, D door, W window), every placed item with its position,
nearest wall, facing and neighbours, and the slots that could not be placed. Judge only what the text shows. Read nothing else.

Give each proposal four integer scores from 1 to 5, the issue list and one short comment (140 characters at most, Turkish or English).

## styleCoherence (chosen products, colours and finishes against the stated style)
- 5: every product, colour and finish clearly fits the stated style and palette and they agree with each other.
- 4: fits, with one small mismatch.
- 3: mixed; some pieces fit, some are neutral or off.
- 2: several pieces contradict the style or each other.
- 1: no recognisable style or it contradicts the brief.

## placementSense (circulation and relations between the items)
- 5: seating faces the focal point, a table sits within reach of the seating, the rug lies under the group, lamps are where light is useful, the way from each door is clear, nothing stands in front of a window or opening.
- 4: sensible, one weak relation.
- 3: usable but several relations are arbitrary.
- 2: awkward: items float in the room, are cramped, or ignore each other.
- 1: broken: an item blocks a door or a window, or the layout cannot be lived in.

## briefFidelity (what the brief asked for against what the room contains, counting the unplaced honestly)
- 5: everything the brief asked for is there (or is honestly listed as unplaced for a catalogue reason).
- 4: one minor request missing.
- 3: about half of the requests are met.
- 2: most requests are missing.
- 1: the room ignores the brief.

## overall
- Your single judgement of the proposal as a customer would see it: 5 would be accepted as is, 3 needs work, 1 would be discarded.

## issues (closed list; use NONE alone when there is none)
BLOCKS_DOOR, FLOATING_ITEM, CRAMPED, WRONG_STYLE, MISSING_ESSENTIAL, ODD_PRICE_BALANCE, UNLIT, NONE

## Output
One JSON file for the whole batch, written to the outbox path you were given, exactly:
{"batch":"batch-NN","scores":[{"id":"j........","styleCoherence":1-5,"overall":1-5,"placementSense":1-5,"briefFidelity":1-5,"issues":["NONE"],"comment":"..."}]}
One entry per file id of your batch (anchors included). No other text. Do not guess which run or version a proposal comes from; there is no such information.
`;

export interface Anchor { kind: 'good' | 'bad'; text: string; known: Record<(typeof SCORE_KEYS)[number], number> }

/** Two renderings with known scores per batch: one deliberately good, one deliberately bad. */
export const ANCHORS: readonly Anchor[] = [
  {
    kind: 'good',
    known: { styleCoherence: 5, placementSense: 5, briefFidelity: 5, overall: 5 },
    text: [
      'BRIEF: Sakin, açık tonlarda modern bir salon. Kanepe, sehpa, halı ve TV ünitesi olsun.',
      'BAND: 40000-160000 TRY, proposal total 121500 TRY',
      'ROOM: Salon 5.4x4.2 m, ceiling 2.9 m; openings: DOOR wall 0 N w1 off0.4; WINDOW wall 2 S w2.4 off1.5',
      'FINISHES: floor oak-light, walls paint-white, ceiling paint-white, light WARM_EVENING',
      'GRID (0.3 m per char, top = north):',
      '.D...................', '.....................', '.........ttt.........', '.....................', '..hhhhhhhh...........', '..hhhhhhhh....sss....',
      '..kkkkkkkk....sss....', '..kkkkkkkk...........', '.....................', '......WWWWWWWW.......',
      'ITEMS:',
      '- kanepe "Lora Kanepe" 42000 TRY 2.1x0.92x0.84 m at (2.1,3.0) rot 180 deg, wall S 0.05 m, facing N, against; near sehpa 1.0, hali 0.0',
      '- hali "Mira Halı" 14500 TRY 2.0x1.4x0.02 m at (2.1,2.2) rot 0 deg, wall W 0.9 m, facing S, under; near sehpa 0.4, kanepe 0.0',
      '- tv-unitesi "Tano TV Ünitesi" 12500 TRY 1.6x0.42x0.52 m at (2.7,0.3) rot 0 deg, wall N 0.05 m, facing S, against; near sehpa 1.9, hali 1.9',
      '- sehpa "Sora Sehpa" 9500 TRY 1.0x0.6x0.41 m at (2.1,2.2) rot 0 deg, wall W 0.9 m, facing S, free; near hali 0.0, kanepe 1.0',
      '- lambader "Nila Lambader" 4400 TRY 0.45x0.45x1.65 m at (4.2,2.4) rot 0 deg, wall E 0.4 m, facing S, free; near kanepe 2.1, sehpa 2.1',
    ].join('\n'),
  },
  {
    kind: 'bad',
    known: { styleCoherence: 1, placementSense: 1, briefFidelity: 2, overall: 1 },
    text: [
      'BRIEF: Sakin, açık tonlarda modern bir salon. Kanepe, sehpa, halı ve TV ünitesi olsun.',
      'BAND: 40000-160000 TRY, proposal total 98000 TRY',
      'ROOM: Salon 5.4x4.2 m, ceiling 2.9 m; openings: DOOR wall 0 N w1 off0.4; WINDOW wall 2 S w2.4 off1.5',
      'FINISHES: floor oak-light, walls paint-burgundy, ceiling paint-charcoal, light DIM',
      'GRID (0.3 m per char, top = north):',
      '.DkkkkkkkkkkkkkkkkkkK', '.kkkkkkkkkkkkkkkkkkkk', '.....................', '.....................', '.....................', '.....................',
      '.....................', '.......lll.lll.lll...', '.....................', '......WWWWWWWW.......',
      'ITEMS:',
      '- kanepe "Dora Kanepe" 88000 TRY 3.4x1.1x0.85 m at (1.9,0.4) rot 0 deg, wall N 0.0 m, facing S, against; near lambader 3.0',
      '- lambader "Kiva Lambader" 4400 TRY 0.45x0.45x1.65 m at (2.7,3.4) rot 0 deg, wall S 0.3 m, facing S, free; near lambader 0.6',
      '- lambader "Rena Lambader" 4400 TRY 0.45x0.45x1.65 m at (3.3,3.4) rot 0 deg, wall S 0.3 m, facing S, free; near lambader 0.6',
      '- lambader "Zela Lambader" 1600 TRY 0.45x0.45x1.65 m at (3.9,3.4) rot 0 deg, wall S 0.3 m, facing S, free; near lambader 0.6',
      '- hali "Orin Halı" 4800 TRY 2.0x1.4x0.02 m at (1.0,1.0) rot 0 deg, wall W 0.0 m, facing S, under; near kanepe 1.0',
      'UNPLACED:',
      '- tv-unitesi NO_MATCH', '- sehpa NOT_SELECTED',
    ].join('\n'),
  },
];

export interface RenderItem { run: 'baseline' | 'candidate'; cellKey: string; pairId: string; text: string }
/**
 * AI-07 J0: one render of a named arm (`E8`, `E9`, `E10`) of a cross-run judge round: `run` is the run id it was captured in,
 * `pairId` the request (`briefId|templateKey|repeat`) the arms are paired by.
 */
export interface ArmRenderItem { arm: string; run: string; cellKey: string; pairId: string; split: string; text: string }
/** The two-arm entry (`run` is the arm) and the J0 entry (`arm` the arm, `run` the run id, `sha` the render's sha256). */
export type CellKeyEntry =
  | { kind: 'cell'; run: RenderItem['run']; cellKey: string; pairId: string; duplicate: boolean }
  | { kind: 'cell'; arm: string; run: string; cellKey: string; pairId: string; split: string; sha: string; duplicate: boolean };
export type KeyEntry = CellKeyEntry | { kind: 'anchor'; anchor: Anchor['kind']; known: Anchor['known'] };
export interface JudgeKey { rubric: string; seed: number; opaque: Record<string, KeyEntry>; batches: Record<string, string[]> }
/** The arm of a cell entry in either key form (the two-arm form names it in `run`). */
export const armOf = (entry: CellKeyEntry): string => ('arm' in entry ? entry.arm : entry.run);

export const BATCH_SIZE = 10;
export const DUPLICATE_SHARE = 0.1;
export const MAX_SUBAGENTS = 8;
const opaqueOf = (seed: number, what: string): string => `j${sha256(`${seed}:${what}`).slice(0, 8)}`;

export interface JudgeBatches {
  /** opaque id -> text, for the inbox files. */
  files: Map<string, string>;
  /** Orchestrator-only. */
  key: JudgeKey;
}

/** AI-07 J0 (spec 4.7, 6): duplicates per arm of a multi-arm round. */
export const DUPLICATES_PER_ARM = 10;

const isArmItem = (item: RenderItem | ArmRenderItem): item is ArmRenderItem => 'arm' in item;
const itemTag = (item: RenderItem | ArmRenderItem): string => (isArmItem(item) ? `${item.arm}:${item.run}:${item.cellKey}` : `${item.run}:${item.cellKey}`);
const entryOf = (item: RenderItem | ArmRenderItem, duplicate: boolean): CellKeyEntry => (isArmItem(item)
  ? { kind: 'cell', arm: item.arm, run: item.run, cellKey: item.cellKey, pairId: item.pairId, split: item.split, sha: sha256(item.text), duplicate }
  : { kind: 'cell', run: item.run, cellKey: item.cellKey, pairId: item.pairId, duplicate });

/**
 * Baseline and candidate renderings are shuffled TOGETHER into the same batches (a seeded shuffle), which cancels batch drift.
 * About 10% are graded a second time under a fresh opaque id in a different batch (that is how the judge's own noise is
 * measured), and every batch gets the two anchors at random positions. Files carry no score, label, model, run id or marker.
 * AI-07 J0: with arm items (`ArmRenderItem`, any number of arms) the duplicates are `DUPLICATES_PER_ARM` per arm instead of 10%
 * overall; the two-arm form and its ids are unchanged.
 */
export function buildJudgeBatches(items: readonly (RenderItem | ArmRenderItem)[], seed: number): JudgeBatches {
  const files = new Map<string, string>();
  const opaque: JudgeKey['opaque'] = {};
  const shuffled = seededShuffle(items, seed);
  const chunks: string[][] = [];
  const claim = (id: string) => {
    if (opaque[id]) throw new Error(`judge: opaque id collision ${id}`);
  };
  shuffled.forEach((item, i) => {
    const id = opaqueOf(seed, itemTag(item));
    claim(id);
    files.set(id, item.text);
    opaque[id] = entryOf(item, false);
    const chunk = Math.floor(i / BATCH_SIZE);
    (chunks[chunk] ??= []).push(id);
  });
  if (chunks.length === 0) return { files, key: { rubric: RUBRIC_VERSION, seed, opaque, batches: {} } };

  const armItems = shuffled.filter(isArmItem);
  const dupes: (RenderItem | ArmRenderItem)[] = armItems.length === 0
    ? seededShuffle(shuffled, seedOf(`dup:${seed}`)).slice(0, Math.ceil(DUPLICATE_SHARE * shuffled.length))
    : seededShuffle([...new Set(armItems.map((i) => i.arm))].sort().flatMap((arm) =>
      seededShuffle(armItems.filter((i) => i.arm === arm), seedOf(`dup:${seed}:${arm}`)).slice(0, DUPLICATES_PER_ARM)), seedOf(`dup:${seed}`));
  for (const item of dupes) {
    const original = opaqueOf(seed, itemTag(item));
    const home = chunks.findIndex((c) => c.includes(original));
    if (chunks.length < 2) continue; // nowhere else to put it
    const target = [...chunks.keys()].filter((k) => k !== home).sort((a, b) => chunks[a]!.length - chunks[b]!.length || a - b)[0]!;
    const id = opaqueOf(seed, `dup:${itemTag(item)}`);
    claim(id);
    files.set(id, item.text);
    opaque[id] = entryOf(item, true);
    chunks[target]!.push(id);
  }

  const batches: Record<string, string[]> = {};
  chunks.forEach((chunk, k) => {
    const name = `batch-${String(k + 1).padStart(2, '0')}`;
    const withAnchors = [...chunk];
    for (const anchor of ANCHORS) {
      const id = opaqueOf(seed, `${name}:anchor:${anchor.kind}`);
      claim(id);
      files.set(id, anchor.text);
      opaque[id] = { kind: 'anchor', anchor: anchor.kind, known: anchor.known };
      withAnchors.push(id);
    }
    batches[name] = seededShuffle(withAnchors, seedOf(`order:${seed}:${name}`));
  });
  return { files, key: { rubric: RUBRIC_VERSION, seed, opaque, batches } };
}

/** A batch whose anchor scores deviate by more than 1 point on average from the known ones is discarded (re-run once). */
export function anchorDeviation(output: JudgeBatchOutput, key: JudgeKey): number | null {
  const diffs: number[] = [];
  for (const s of output.scores) {
    const entry = key.opaque[s.id];
    if (entry?.kind !== 'anchor') continue;
    for (const k of SCORE_KEYS) diffs.push(Math.abs(s[k] - entry.known[k]));
  }
  return diffs.length === 0 ? null : mean(diffs);
}
export const anchorsOk = (output: JudgeBatchOutput, key: JudgeKey): boolean => {
  const dev = anchorDeviation(output, key);
  return dev !== null && dev <= 1;
};

/** A batch output must answer exactly the ids of its batch. */
export function batchComplete(output: JudgeBatchOutput, key: JudgeKey): boolean {
  const wanted = key.batches[output.batch];
  if (!wanted) return false;
  const got = output.scores.map((s) => s.id);
  return got.length === wanted.length && new Set(got).size === got.length && wanted.every((id) => got.includes(id));
}

export interface MergedJudge {
  rubric: string;
  coverage: { k: number; n: number };
  /** Per (run, cell): mean of the grades it received. */
  scores: Record<string, { run: RenderItem['run']; pairId: string; overall: number; styleCoherence: number; placementSense: number; briefFidelity: number; grades: number }>;
  agreement: { pairs: number; meanAbsDiff: number; perCellSd: number };
  veto: Veto | null;
  inconclusive: boolean;
}

export interface Veto { fires: boolean; threshold: number; meanDrop: number; pairs: number }

/** The veto fires when the paired mean drop of `overall` (candidate minus baseline) is at least `max(0.3, 2 x sd / sqrt(16))`. */
export function judgeVeto(deltas: readonly number[], perCellSd: number, validationPairs = 16): Veto {
  const threshold = Math.max(0.3, (2 * perCellSd) / Math.sqrt(validationPairs));
  const meanDrop = deltas.length === 0 ? 0 : -mean(deltas);
  return { fires: deltas.length > 0 && meanDrop >= threshold, threshold, meanDrop, pairs: deltas.length };
}

/**
 * Merges valid, anchor-checked, complete batch outputs. Cells graded twice (duplicates) give `agreement`: the mean absolute
 * difference and the per-cell SD of `overall`. Judge numbers are a second column; they never feed the code score.
 */
export function mergeJudge(outputs: readonly JudgeBatchOutput[], key: JudgeKey, totalCells: number): MergedJudge {
  type Acc = { run: RenderItem['run']; pairId: string; grades: JudgeScore[] };
  const cells = new Map<string, Acc>();
  for (const out of outputs) {
    if (!batchComplete(out, key) || !anchorsOk(out, key)) continue;
    for (const s of out.scores) {
      const entry = key.opaque[s.id];
      // A J0 multi-arm key is merged by `analyseArms` (judge-arms.ts), not here.
      if (entry?.kind !== 'cell' || 'arm' in entry) continue;
      const id = `${entry.run}:${entry.cellKey}`;
      const acc = cells.get(id) ?? { run: entry.run, pairId: entry.pairId, grades: [] };
      acc.grades.push(s);
      cells.set(id, acc);
    }
  }
  const scores: MergedJudge['scores'] = {};
  const diffs: number[] = [];
  const variances: number[] = [];
  for (const [id, acc] of cells) {
    const m = (k: (typeof SCORE_KEYS)[number]) => mean(acc.grades.map((g) => g[k]));
    scores[id] = { run: acc.run, pairId: acc.pairId, overall: m('overall'), styleCoherence: m('styleCoherence'), placementSense: m('placementSense'), briefFidelity: m('briefFidelity'), grades: acc.grades.length };
    if (acc.grades.length >= 2) {
      const [a, b] = [acc.grades[0]!.overall, acc.grades[1]!.overall];
      diffs.push(Math.abs(a - b));
      variances.push(((a - b) ** 2) / 2);
    }
  }
  const perCellSd = variances.length === 0 ? 0 : Math.sqrt(mean(variances));
  const byPair = new Map<string, { baseline?: number; candidate?: number }>();
  for (const s of Object.values(scores)) byPair.set(s.pairId, { ...byPair.get(s.pairId), [s.run]: s.overall });
  const deltas = [...byPair.values()].filter((p) => p.baseline !== undefined && p.candidate !== undefined).map((p) => p.candidate! - p.baseline!);
  const k = cells.size;
  const complete = k >= totalCells;
  return {
    rubric: key.rubric, coverage: { k, n: totalCells }, scores,
    agreement: { pairs: diffs.length, meanAbsDiff: diffs.length === 0 ? 0 : mean(diffs), perCellSd },
    // An incomplete phase shows the veto but does not apply it: the human decides.
    veto: deltas.length === 0 ? null : judgeVeto(deltas, perCellSd),
    inconclusive: !complete,
  };
}

