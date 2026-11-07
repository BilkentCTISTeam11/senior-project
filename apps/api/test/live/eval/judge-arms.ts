import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mean, mcnemarExact, pairedStats, type PairedStats } from './aggregate';
import type { CellResult } from './cell-types';
import { seededShuffle, seedOf, sha256 } from './hash';
import {
  anchorsOk, armOf, batchComplete, BATCH_SIZE, buildJudgeBatches, DUPLICATES_PER_ARM, ISSUES, JudgeBatchOutputSchema, MAX_SUBAGENTS, RUBRIC_MD, RUBRIC_VERSION,
  SCORE_KEYS, type Anchor, type ArmRenderItem, type CellKeyEntry, type Issue, type JudgeBatchOutput, type JudgeKey, type JudgeScore,
} from './judge';
import { deserialiseLayoutInput, loadCorpus, rebuildCore, renderNamesOf, type CorpusEntry } from './layout-capture';
import { runDir } from './out-dir';
import { RENDER_VERSION, renderProposalText } from './render-proposal';
import { readCells } from './spend';

/**
 * AI-07 J0 (spec 4.7, round 3 in section 6): the cross-run, multi-arm judge tooling.
 *
 * Rendering (`layout-replay.ts --render-arms <run>[+<run>]:<arm>,...`): each arm is the **captured** result of its own run(s),
 * rebuilt from that run's own `ProposalCore` (its plan, unplaced list and `ROOM_FULL` slots), never a replay. Arms are paired by
 * the user request `briefId|templateKey|repeat` (the cell key differs per run through the config hash). A request is rendered only
 * when every arm has an OK, non-excluded cell with a captured proposal; the others are left out and listed with the reason per arm.
 * An optional selection (the held-out validation slice, `pickSlice`) restricts the requests of the split it names.
 *
 * Merging (`judge-merge.ts --dir <judgeDir>`): named pairings (`E10-E8` = E10 minus E8) with paired Δ, SD, SE and the win / tie /
 * loss sign test per score; per-arm tag counts and an exact paired McNemar on CRAMPED (and BLOCKS_DOOR, MISSING_ESSENTIAL); the
 * duplicates per arm; the calibration anchors; and a null control (pairs whose two renders are byte-identical), all per split.
 * The primary numbers use each render's original grade only; duplicates measure the judge's own noise (this reproduces the
 * published rounds 1 and 2 exactly). `round3Gates` evaluates the pre-registered spec 6 rules on unrounded numbers.
 */

export const MAX_ARMS = 3;
export const ARM_NAME = /^[A-Za-z0-9_]+$/;
export interface ArmSpec { arm: string; runs: string[] }

/** `e9c0-hs:E8,e9e-hs:E9,e10e-hs:E10` (a `+` joins several runs into one arm, e.g. `e9c0-hs+e9c0-v:E8`). */
export function parseRenderArms(text: string): ArmSpec[] {
  const specs = text.split(',').filter(Boolean).map((part) => {
    const at = part.lastIndexOf(':');
    const arm = part.slice(at + 1);
    const runs = at > 0 ? part.slice(0, at).split('+').filter(Boolean) : [];
    if (at <= 0 || runs.length === 0 || !ARM_NAME.test(arm)) throw new Error(`render-arms: "${part}" is not <run>[+<run>]:<arm> (arm ${ARM_NAME})`);
    return { arm, runs };
  });
  if (specs.length < 2 || specs.length > MAX_ARMS) throw new Error(`render-arms: 2 to ${MAX_ARMS} arms, got ${specs.length}`);
  if (new Set(specs.map((s) => s.arm)).size !== specs.length) throw new Error('render-arms: arm names repeat');
  const runs = specs.flatMap((s) => s.runs);
  if (new Set(runs).size !== runs.length) throw new Error('render-arms: a run is given twice');
  return specs;
}

/** The pairing key of a user request (not the cell key: that holds the config hash). */
export const requestKeyOf = (c: Pick<CellResult, 'briefId' | 'templateKey' | 'repeat'>): string => `${c.briefId}|${c.templateKey}|${c.repeat}`;

const VERSIONED = /^E(\d+)$/;
/**
 * Named pairings, later arm minus earlier arm. Arms named `E<n>` are ordered by n whatever order the CLI gave them in (J0 review
 * F4), so [E10, E8, E9] still gives E10-E8, E10-E9, E9-E8; other names keep the given order.
 */
export function defaultPairings(arms: readonly string[]): string[] {
  const ordered = arms.every((a) => VERSIONED.test(a)) ? [...arms].sort((x, y) => Number(VERSIONED.exec(x)![1]) - Number(VERSIONED.exec(y)![1])) : [...arms];
  const out: string[] = [];
  for (let i = ordered.length - 1; i > 0; i--) for (let j = 0; j < i; j++) out.push(`${ordered[i]}-${ordered[j]}`);
  return out;
}

/** One arm as loaded: every cell of its runs and the captures that loaded. */
export interface ArmData { arm: string; runs: readonly string[]; cells: readonly CellResult[]; entries: readonly CorpusEntry[] }

/** Loads each run on its own (`loadCorpus` refuses to mix capture versions or code states, which is exactly what arms do). */
export function loadArms(specs: readonly ArmSpec[], env: NodeJS.ProcessEnv = process.env): ArmData[] {
  return specs.map(({ arm, runs }) => {
    const cells: CellResult[] = [];
    const entries: CorpusEntry[] = [];
    for (const runId of runs) {
      const dir = runDir(runId, env);
      cells.push(...readCells(join(dir, 'cells.jsonl')));
      entries.push(...loadCorpus([{ runId, dir }]).entries);
    }
    return { arm, runs, cells, entries };
  });
}

/** Restricts the requests of `split` to `keys` (the held-out slice); other splits are unrestricted. */
export interface Selection { split: string; seed?: number; n?: number; keys: string[] }

/** A selection must name its split (J0 review F8): a bare key list would silently restrict every split. */
export function readSelection(file: string): Selection {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (Array.isArray(raw) || typeof raw !== 'object' || raw === null) throw new Error(`selection ${file}: must be { split, keys }, not a bare list`);
  const sel = raw as Partial<Selection>;
  if (typeof sel.split !== 'string' || !sel.split) throw new Error(`selection ${file}: no split`);
  if (!Array.isArray(sel.keys) || sel.keys.some((k) => typeof k !== 'string')) throw new Error(`selection ${file}: no keys list`);
  return sel as Selection;
}

export interface MatchedRequest { key: string; split: string; arms: Record<string, CorpusEntry> }
export interface MissingRequest { key: string; split: string; arms: Record<string, string> }
export interface ArmMatch {
  arms: string[];
  /** Requests every arm can render, sorted by key. */
  requests: MatchedRequest[];
  /** Requests at least one arm lacks: per arm `ok` or why not (`no cell`, `excluded`, `outcome X`, `no capture`, `no proposal`). */
  missing: MissingRequest[];
  /** Complete requests per split (before the selection). */
  completeBySplit: Record<string, number>;
  /** Per arm: cells and renderable cells. */
  perArm: Record<string, { runs: readonly string[]; cells: number; renderable: number }>;
  /** Complete requests of the selection's split left out because they are not in the selection. */
  notSelected: number;
}

/**
 * Pairs the arms by request. Throws when one arm holds a request twice (two runs of one arm overlap) or when two arms place the
 * same request in different splits.
 */
export function matchArms(arms: readonly ArmData[], selection?: Selection): ArmMatch {
  type Slot = { split: string; status: string; entry?: CorpusEntry };
  const perArm: ArmMatch['perArm'] = {};
  const maps = arms.map(({ arm, runs, cells, entries }) => {
    const byCell = new Map(entries.map((e) => [e.capture.cellKey, e]));
    const m = new Map<string, Slot>();
    for (const c of cells) {
      const key = requestKeyOf(c);
      if (m.has(key)) throw new Error(`render-arms: arm ${arm} holds request ${key} twice`);
      const entry = byCell.get(c.cellKey);
      const status = c.excluded ? 'excluded' : c.outcome !== 'OK' ? `outcome ${c.outcome}` : !entry ? 'no capture' : !entry.capture.proposal ? 'no proposal' : 'ok';
      m.set(key, { split: c.split, status, ...(status === 'ok' ? { entry } : {}) });
    }
    perArm[arm] = { runs, cells: cells.length, renderable: [...m.values()].filter((s) => s.status === 'ok').length };
    return m;
  });
  const names = arms.map((a) => a.arm);
  const keys = [...new Set(maps.flatMap((m) => [...m.keys()]))].sort();
  const requests: MatchedRequest[] = [];
  const missing: MissingRequest[] = [];
  const completeBySplit: Record<string, number> = {};
  const wanted = selection ? new Set(selection.keys) : null;
  let notSelected = 0;
  for (const key of keys) {
    const slots = maps.map((m) => m.get(key));
    const splits = new Set(slots.flatMap((s) => (s ? [s.split] : [])));
    if (splits.size > 1) throw new Error(`render-arms: request ${key} is in splits ${[...splits].join(', ')}`);
    const split = [...splits][0]!;
    if (slots.every((s) => s?.status === 'ok')) {
      completeBySplit[split] = (completeBySplit[split] ?? 0) + 1;
      if (wanted && selection!.split === split && !wanted.has(key)) { notSelected++; continue; }
      requests.push({ key, split, arms: Object.fromEntries(names.map((arm, i) => [arm, slots[i]!.entry!])) });
    } else {
      missing.push({ key, split, arms: Object.fromEntries(names.map((arm, i) => [arm, slots[i]?.status ?? 'no cell'])) });
    }
  }
  return { arms: names, requests, missing, completeBySplit, perArm, notSelected };
}

/**
 * The held-out slice (spec 6, finding 14): `n` request keys chosen by a fixed seed before any render is seen, stratified by brief
 * (briefs in a seeded order, each brief's requests in a seeded order, taken round-robin), returned sorted.
 */
export function pickSlice(keys: readonly string[], n: number, seed: number): string[] {
  const byBrief = new Map<string, string[]>();
  for (const k of [...keys].sort()) {
    const brief = k.split('|')[0]!;
    byBrief.set(brief, [...(byBrief.get(brief) ?? []), k]);
  }
  const queues = seededShuffle([...byBrief.keys()].sort(), seedOf(`slice:${seed}:briefs`)).map((b) => seededShuffle(byBrief.get(b)!, seedOf(`slice:${seed}:${b}`)));
  const picked: string[] = [];
  for (let round = 0; picked.length < n && queues.some((q) => q.length > round); round++) {
    for (const q of queues) if (picked.length < n && q[round]) picked.push(q[round]!);
  }
  return picked.sort();
}

/** The judge render of one arm: its own captured core around its own captured solve (as the live run rendered it). */
export function capturedRender(entry: CorpusEntry): string {
  const p = entry.capture.proposal;
  if (!p) throw new Error(`render-arms: ${entry.capture.cellKey.slice(0, 12)} has no captured proposal`);
  const input = deserialiseLayoutInput(entry.capture.input);
  return renderProposalText(rebuildCore(p, input, entry.capture.result, entry.capture.result), input.room, renderNamesOf(p));
}

/** The highest batch number `JudgeBatchOutputSchema` accepts (`batch-NN`). */
export const MAX_BATCHES = 99;

/**
 * The arm whose own cell decides whether a request's room is tight (pre-registered, J0 review F3): E10's
 * `candidateFootprints.tight`, applied to all arms of that request (only E10 cells carry the field).
 */
export const TIGHT_FROM = 'E10';
export const OVER_CAPACITY = 'ROOM_OVER_CAPACITY';

/** Per request, orchestrator only: each arm's own capacity warning and the tight decision (null when unknown). */
export interface RequestInfo { split: string; overCapacity: Record<string, boolean>; tight: boolean | null }

/** What `key.json` of a J0 round holds besides the two-arm fields. */
export interface ArmsKeyExtra {
  /** Random, stored only here: the opaque ids cannot be recomputed from the arguments and the cell keys (J0 review F6). */
  nonce: string;
  arms: Record<string, { runs: readonly string[]; renders: number }>;
  pairings: string[];
  cells: number;
  requests: number;
  missing: MissingRequest[];
  selection: (Omit<Selection, 'keys'> & { keys: number; notSelected: number }) | null;
  tightFrom: string | null;
  requestInfo: Record<string, RequestInfo>;
}

/** The per-request capacity warning and tightness, from each arm's own cell (tightness from `TIGHT_FROM`). */
export function requestInfoOf(match: ArmMatch): { tightFrom: string | null; requestInfo: Record<string, RequestInfo> } {
  const tightFrom = match.arms.includes(TIGHT_FROM) ? TIGHT_FROM : null;
  return {
    tightFrom,
    requestInfo: Object.fromEntries(match.requests.map((r) => [r.key, {
      split: r.split,
      overCapacity: Object.fromEntries(match.arms.map((arm) => [arm, (r.arms[arm]!.cell.warnCodes?.[OVER_CAPACITY] ?? 0) > 0])),
      tight: tightFrom ? r.arms[tightFrom]!.cell.candidateFootprints?.tight ?? null : null,
    }])),
  };
}

/**
 * Writes one blind inbox of all arms (like `judge-export.ts`): `inbox/` for the subagents, `key.json` (arm, run, cell, request,
 * split and render sha per opaque id; the missing list; per request the warning and tightness) for the orchestrator only, an
 * empty `outbox/`. Refuses an existing directory (J0 review F5): a graded outbox must never lose its key.
 */
export function writeArmsJudge(
  dir: string, match: ArmMatch, seedText: string, selection?: Selection, nonce: string = randomBytes(16).toString('hex'),
): { renders: number; batches: number; files: number } {
  if (existsSync(dir)) throw new Error(`render-arms: ${dir} exists; refusing to overwrite a judge directory (choose a new --out)`);
  const items: ArmRenderItem[] = match.requests.flatMap((r) => match.arms.map((arm) => {
    const e = r.arms[arm]!;
    return { arm, run: e.runId, cellKey: e.capture.cellKey, pairId: r.key, split: r.split, text: capturedRender(e) };
  }));
  const { files, key } = buildJudgeBatches(items, seedOf(`render-arms:${seedText}:${nonce}`));
  const batches = Object.keys(key.batches).length;
  if (batches > MAX_BATCHES) throw new Error(`render-arms: ${batches} batches, the outbox schema takes ${MAX_BATCHES}`);
  mkdirSync(join(dir, 'inbox'), { recursive: true });
  mkdirSync(join(dir, 'outbox'), { recursive: true });
  for (const [id, body] of files) writeFileSync(join(dir, 'inbox', `${id}.txt`), body);
  for (const [batch, ids] of Object.entries(key.batches)) writeFileSync(join(dir, 'inbox', `${batch}.json`), JSON.stringify({ batch, files: ids }, null, 2));
  writeFileSync(join(dir, 'rubric.md'), RUBRIC_MD);
  const extra: ArmsKeyExtra = {
    nonce,
    arms: Object.fromEntries(match.arms.map((arm) => [arm, { runs: match.perArm[arm]!.runs, renders: match.requests.length }])),
    pairings: defaultPairings(match.arms), cells: items.length, requests: match.requests.length, missing: match.missing,
    selection: selection ? { split: selection.split, ...(selection.seed !== undefined ? { seed: selection.seed } : {}), ...(selection.n !== undefined ? { n: selection.n } : {}), keys: selection.keys.length, notSelected: match.notSelected } : null,
    ...requestInfoOf(match),
  };
  writeFileSync(join(dir, 'key.json'), JSON.stringify({ ...key, ...extra }, null, 2));
  writeFileSync(join(dir, 'judge.meta.json'), JSON.stringify({
    rubric: RUBRIC_VERSION, render: RENDER_VERSION, model: 'sonnet', maxSubagents: MAX_SUBAGENTS, maxConcurrent: 3, usageBefore: null, usageAfter: null, subagents: 0, batchesDone: 0,
  }, null, 2));
  return { renders: items.length, batches, files: files.size };
}

/** Batches `writeArmsJudge` will make: one per 10 originals; duplicates join existing batches. */
export const batchesFor = (renders: number): number => Math.ceil(renders / BATCH_SIZE);

/** The count-only (dry) summary: no render is built or shown. */
export function renderArmCount(match: ArmMatch, selection?: Selection): string {
  const out: string[] = [];
  for (const arm of match.arms) {
    const a = match.perArm[arm]!;
    out.push(`arm ${arm} (${a.runs.join('+')}): cells ${a.cells}, renderable ${a.renderable}`);
  }
  out.push(`requests with all ${match.arms.length} arms: ${Object.entries(match.completeBySplit).sort().map(([s, n]) => `${s} ${n}`).join(', ') || '0'}`);
  if (selection) out.push(`selection (${selection.split}, ${selection.keys.length} keys): selected ${match.requests.filter((r) => r.split === selection.split).length}, not selected ${match.notSelected}`);
  const renders = match.requests.length * match.arms.length;
  out.push(`to render: ${match.requests.length} requests, ${renders} renders, ${batchesFor(renders)} batches (+ up to ${DUPLICATES_PER_ARM} duplicates per arm inside them, 2 anchors per batch)`);
  out.push(`left out (an arm missing): ${match.missing.length}`);
  for (const m of match.missing) out.push(`- ${m.key} [${m.split}] ${match.arms.map((arm) => `${arm}: ${m.arms[arm]}`).join('; ')}`);
  return `${out.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------------------------- merge

export type ScoreKey = (typeof SCORE_KEYS)[number];
/** The tags the round's gates and vetoes use; McNemar per pairing. */
export const TRACKED_TAGS = ['CRAMPED', 'BLOCKS_DOOR', 'MISSING_ESSENTIAL'] as const satisfies readonly Issue[];

export interface PairingResult {
  pairing: string; a: string; b: string; requests: number;
  dims: Record<ScoreKey, PairedStats & { meanA: number; meanB: number }>;
  /** Per tracked tag: renders carrying it in A and in B, and the exact paired McNemar (A only vs B only). */
  tags: Record<(typeof TRACKED_TAGS)[number], { a: number; b: number; aOnly: number; bOnly: number; pTwoSided: number; pAWorse: number }>;
  /** Pairs whose two renders are byte-identical; null when the key carries no render sha (and no inbox was given). */
  nullControl: { pairs: number; dims: Record<ScoreKey, number> } | null;
}
/** Pairings and tag counts over one list of requests (a split, or its tight / other part). */
export interface Block { requests: number; tags: Record<string, Record<Issue, number>>; pairings: PairingResult[] }
export interface SplitAnalysis extends Block {
  /** Requests left out at render time because an arm was missing (from `key.missing`): those only one arm lacked, per arm. */
  leftOut: { total: number; armOnly: Record<string, number>; several: number } | null;
  /** Per arm: renders carrying the capacity warning, CRAMPED among them (the warning's precision), and warned among CRAMPED. */
  warning: Record<string, { warned: number; crampedWarned: number; cramped: number; precision: number; recall: number }> | null;
  /** The same block over the tight requests and over the others (tightness from `tightFrom`); `unknown` lack the decision. */
  tight: { from: string; tight: Block; other: Block; unknown: number } | null;
}
export type RejectReason = 'incomplete' | 'anchors' | 'unknown' | 'superseded';
export interface RetestResult {
  /** The earlier round's judge directory, its arm and this round's arm (joined by cell key). */
  dir: string; historyArm: string; arm: string; matched: number;
  /** This round minus the earlier round, per score: mean, mean absolute difference and the share of equal grades. */
  dims: Record<ScoreKey, { meanDiff: number; meanAbsDiff: number; equal: number }>;
  cramped: { both: number; nowOnly: number; thenOnly: number };
}
export interface ArmsAnalysis {
  rubric: string; arms: string[]; pairings: string[];
  /** Original renders graded (from accepted batches) / original renders in the key. */
  coverage: { k: number; n: number };
  batches: { total: number; accepted: number; rejected: { batch: string; reason: RejectReason }[]; missing: string[] };
  /** Mean absolute deviation from the known scores per anchor kind, over the complete batches. */
  anchors: Record<Anchor['kind'], number>;
  /** Per arm: renders graded twice, the mean absolute difference per score and the per-cell SD of `overall`. */
  duplicates: Record<string, { pairs: number; meanAbsDiff: Record<ScoreKey, number>; perCellSdOverall: number }>;
  splits: Record<string, SplitAnalysis>;
  retest: RetestResult[];
  inconclusive: boolean;
}

export type ArmsKey = JudgeKey & {
  arms?: Record<string, unknown>; pairings?: string[]; missing?: MissingRequest[]; tightFrom?: string | null; requestInfo?: Record<string, RequestInfo>;
};

const cellEntries = (key: JudgeKey): [string, CellKeyEntry][] => Object.entries(key.opaque).filter((e): e is [string, CellKeyEntry] => e[1].kind === 'cell');

/** The arms of a key in either form: the J0 `arms` record, the two-arm `arms` labels, or (judge-export keys) baseline/candidate. */
export function keyArms(key: JudgeKey & { arms?: Record<string, unknown> }): string[] {
  if (key.arms) {
    const names = Object.keys(key.arms);
    return names.includes('baseline') && names.includes('candidate') && names.length === 2 ? ['baseline', 'candidate'] : names;
  }
  return [...new Set(cellEntries(key).map(([, e]) => armOf(e)))].sort();
}

/**
 * The batch outputs to use: per batch the **first** output that answers exactly its ids with anchors within 1 point (J0 review
 * F1: a re-run after an anchor failure is accepted whatever its file name); every other output is listed with its reason.
 */
export function acceptOutputs(outputs: readonly JudgeBatchOutput[], key: JudgeKey): {
  accepted: JudgeBatchOutput[]; rejected: { batch: string; reason: RejectReason }[]; devs: Record<Anchor['kind'], number[]>; answered: Set<string>;
} {
  const rejected: { batch: string; reason: RejectReason }[] = [];
  const accepted: JudgeBatchOutput[] = [];
  const devs: Record<Anchor['kind'], number[]> = { good: [], bad: [] };
  const done = new Set<string>();
  const answered = new Set<string>();
  for (const out of outputs) {
    if (!key.batches[out.batch]) { rejected.push({ batch: out.batch, reason: 'unknown' }); continue; }
    answered.add(out.batch);
    if (done.has(out.batch)) { rejected.push({ batch: out.batch, reason: 'superseded' }); continue; }
    if (!batchComplete(out, key)) { rejected.push({ batch: out.batch, reason: 'incomplete' }); continue; }
    for (const s of out.scores) {
      const e = key.opaque[s.id];
      if (e?.kind === 'anchor') devs[e.anchor].push(mean(SCORE_KEYS.map((k) => Math.abs(s[k] - e.known[k]))));
    }
    if (!anchorsOk(out, key)) { rejected.push({ batch: out.batch, reason: 'anchors' }); continue; }
    done.add(out.batch);
    accepted.push(out);
  }
  return { accepted, rejected, devs, answered };
}

/** Original grades of accepted outputs by `arm \0 cellKey` (the retest join). */
export function gradesByCell(outputs: readonly JudgeBatchOutput[], key: JudgeKey): Map<string, JudgeScore> {
  const out = new Map<string, JudgeScore>();
  for (const o of acceptOutputs(outputs, key).accepted) {
    for (const s of o.scores) {
      const e = key.opaque[s.id];
      if (e?.kind === 'cell' && !e.duplicate) out.set(`${armOf(e)}\u0000${e.cellKey}`, s);
    }
  }
  return out;
}

/** Test-retest of one arm against an earlier round's arm over the same scenes (same cell key: the same captured render). */
export function retest(
  now: Map<string, JudgeScore>, arm: string, then: Map<string, JudgeScore>, historyArm: string, dir: string,
): RetestResult {
  const pairs = [...now].flatMap(([k, s]) => {
    const [a, cellKey] = k.split('\u0000') as [string, string];
    const t = a === arm ? then.get(`${historyArm}\u0000${cellKey}`) : undefined;
    return t ? [[s, t] as const] : [];
  });
  const has = (s: JudgeScore) => s.issues.includes('CRAMPED');
  return {
    dir, historyArm, arm, matched: pairs.length,
    dims: Object.fromEntries(SCORE_KEYS.map((k) => [k, {
      meanDiff: mean(pairs.map(([x, y]) => x[k] - y[k])), meanAbsDiff: mean(pairs.map(([x, y]) => Math.abs(x[k] - y[k]))),
      equal: pairs.length === 0 ? NaN : pairs.filter(([x, y]) => x[k] === y[k]).length / pairs.length,
    }])) as RetestResult['dims'],
    cramped: { both: pairs.filter(([x, y]) => has(x) && has(y)).length, nowOnly: pairs.filter(([x, y]) => has(x) && !has(y)).length, thenOnly: pairs.filter(([x, y]) => !has(x) && has(y)).length },
  };
}

/**
 * Merges the outbox of a J0 (or two-arm) key (batches as `acceptOutputs`). `shaOf(id)` supplies a render's sha when the key does
 * not carry it (e.g. from the inbox file).
 */
export function analyseArms(outputs: readonly JudgeBatchOutput[], key: ArmsKey, shaOf?: (id: string) => string | undefined): ArmsAnalysis {
  const arms = keyArms(key);
  const pairings = key.pairings ?? defaultPairings(arms);
  for (const p of pairings) {
    const [a, b, more] = p.split('-');
    if (more !== undefined || !a || !b || !arms.includes(a) || !arms.includes(b)) throw new Error(`judge arms: pairing ${p} does not name two arms of ${arms.join(', ')}`);
  }
  const { accepted, rejected, devs, answered } = acceptOutputs(outputs, key);
  const original = new Map<string, JudgeScore>();
  const second = new Map<string, JudgeScore>();
  const tagOf = (e: CellKeyEntry) => `${armOf(e)}\u0000${e.pairId}`;
  for (const out of accepted) {
    for (const s of out.scores) {
      const e = key.opaque[s.id];
      if (e?.kind !== 'cell') continue;
      (e.duplicate ? second : original).set(tagOf(e), s);
    }
  }
  const entries = cellEntries(key);
  const originals = entries.filter(([, e]) => !e.duplicate);
  const shaById = new Map(originals.map(([id, e]) => [tagOf(e), 'sha' in e ? e.sha : shaOf?.(id)]));
  const splitOf = new Map(originals.map(([, e]) => [e.pairId, 'split' in e ? e.split : 'all']));

  const duplicates: ArmsAnalysis['duplicates'] = {};
  for (const arm of arms) {
    const pairs = entries.filter(([, e]) => e.duplicate && armOf(e) === arm).flatMap(([, e]) => {
      const x = original.get(tagOf(e)), y = second.get(tagOf(e));
      return x && y ? [[x, y] as const] : [];
    });
    duplicates[arm] = {
      pairs: pairs.length,
      meanAbsDiff: Object.fromEntries(SCORE_KEYS.map((k) => [k, mean(pairs.map(([x, y]) => Math.abs(x[k] - y[k])))])) as Record<ScoreKey, number>,
      perCellSdOverall: pairs.length === 0 ? NaN : Math.sqrt(mean(pairs.map(([x, y]) => ((x.overall - y.overall) ** 2) / 2))),
    };
  }

  const grade = (arm: string, r: string) => original.get(`${arm}\u0000${r}`)!;
  const block = (requests: readonly string[]): Block => {
    const tags = Object.fromEntries(arms.map((arm) => [arm, Object.fromEntries(ISSUES.map((t) => [t, requests.filter((r) => grade(arm, r).issues.includes(t)).length]))])) as Block['tags'];
    const results: PairingResult[] = pairings.map((pairing) => {
      const [a, b] = pairing.split('-') as [string, string];
      const dims = Object.fromEntries(SCORE_KEYS.map((k) => [k, {
        ...pairedStats(requests.map((r) => grade(a, r)[k] - grade(b, r)[k])), meanA: mean(requests.map((r) => grade(a, r)[k])), meanB: mean(requests.map((r) => grade(b, r)[k])),
      }])) as PairingResult['dims'];
      const tagRows = Object.fromEntries(TRACKED_TAGS.map((t) => {
        const has = (arm: string, r: string) => grade(arm, r).issues.includes(t);
        const aOnly = requests.filter((r) => has(a, r) && !has(b, r)).length;
        const bOnly = requests.filter((r) => !has(a, r) && has(b, r)).length;
        const m = mcnemarExact(aOnly, bOnly);
        return [t, { a: tags[a]![t], b: tags[b]![t], aOnly, bOnly, pTwoSided: m.pTwoSided, pAWorse: m.pAWorse }];
      })) as PairingResult['tags'];
      const shas = requests.map((r) => [shaById.get(`${a}\u0000${r}`), shaById.get(`${b}\u0000${r}`)] as const);
      const nullControl = shas.some(([x, y]) => x === undefined || y === undefined) ? null : (() => {
        const same = requests.filter((_, i) => shas[i]![0] === shas[i]![1]);
        return { pairs: same.length, dims: Object.fromEntries(SCORE_KEYS.map((k) => [k, mean(same.map((r) => grade(a, r)[k] - grade(b, r)[k]))])) as Record<ScoreKey, number> };
      })();
      return { pairing, a, b, requests: requests.length, dims, tags: tagRows, nullControl };
    });
    return { requests: requests.length, tags, pairings: results };
  };

  const info = key.requestInfo;
  const splits: ArmsAnalysis['splits'] = {};
  for (const split of [...new Set(splitOf.values())].sort()) {
    const requests = [...splitOf].filter(([, s]) => s === split).map(([r]) => r).sort()
      .filter((r) => arms.every((arm) => original.has(`${arm}\u0000${r}`)));
    const missing = key.missing?.filter((m) => m.split === split);
    const leftOut = missing ? {
      total: missing.length,
      armOnly: Object.fromEntries(arms.map((arm) => [arm, missing.filter((m) => m.arms[arm] !== 'ok' && arms.every((o) => o === arm || m.arms[o] === 'ok')).length])),
      several: missing.filter((m) => arms.filter((o) => m.arms[o] !== 'ok').length > 1).length,
    } : null;
    const warning = info ? Object.fromEntries(arms.map((arm) => {
      const warned = requests.filter((r) => info[r]?.overCapacity[arm]);
      const cramped = requests.filter((r) => grade(arm, r).issues.includes('CRAMPED'));
      const crampedWarned = warned.filter((r) => grade(arm, r).issues.includes('CRAMPED')).length;
      return [arm, { warned: warned.length, crampedWarned, cramped: cramped.length, precision: warned.length === 0 ? NaN : crampedWarned / warned.length, recall: cramped.length === 0 ? NaN : crampedWarned / cramped.length }];
    })) : null;
    const tight = info && key.tightFrom ? {
      from: key.tightFrom,
      tight: block(requests.filter((r) => info[r]?.tight === true)),
      other: block(requests.filter((r) => info[r]?.tight === false)),
      unknown: requests.filter((r) => info[r]?.tight !== true && info[r]?.tight !== false).length,
    } : null;
    splits[split] = { ...block(requests), leftOut, warning, tight };
  }
  const k = originals.filter(([, e]) => original.has(tagOf(e))).length;
  return {
    rubric: key.rubric, arms, pairings, coverage: { k, n: originals.length },
    batches: { total: Object.keys(key.batches).length, accepted: accepted.length, rejected, missing: Object.keys(key.batches).filter((b) => !answered.has(b)).sort() },
    anchors: { good: mean(devs.good), bad: mean(devs.bad) },
    duplicates, splits, retest: [], inconclusive: k < originals.length,
  };
}

// ---------------------------------------------------------------------------------------------------------------- round 3 gates

export type Verdict = 'PASS' | 'FAIL' | 'VETO' | 'CLEAR' | 'N/A';
export interface GateRule { id: string; split: string; kind: 'pass' | 'veto' | 'held-out'; rule: string; value: string; verdict: Verdict }
export interface Round3Gates { applicable: boolean; reason?: string; inconclusive: boolean; rules: GateRule[]; passed: boolean | null; vetoed: boolean | null; heldOut: boolean | null }

/**
 * The spec 6 round 3 rules, evaluated on unrounded numbers (J0 review F2). Pass (hard): E10-E8 placement Δ ≥ +0.30; E10 CRAMPED
 * ≤ E9 + 3 and the one-sided exact McNemar `pAWorse` of E10-E9 not < 0.1 (pre-registered 41017257); BLOCKS_DOOR E10 ≤ E8; E10-E9
 * placement Δ ≥ 0. Vetoes (hard): MISSING_ESSENTIAL E10 > E9 + 3; briefFidelity Δ ≤ −0.3 vs E9; overall Δ ≤ −0.3 vs E8 or E9.
 * Held-out (validation): E10-E8 placement Δ > 0 and E10 CRAMPED ≤ E9. Not applicable without E10-E8 and E10-E9 (F4).
 */
export function round3Gates(a: ArmsAnalysis): Round3Gates {
  if (!a.pairings.includes('E10-E8') || !a.pairings.includes('E10-E9')) {
    return { applicable: false, reason: `pairings ${a.pairings.join(', ')} lack E10-E8 / E10-E9`, inconclusive: a.inconclusive, rules: [], passed: null, vetoed: null, heldOut: null };
  }
  const rules: GateRule[] = [];
  const pair = (split: string, name: string) => a.splits[split]?.pairings.find((p) => p.pairing === name);
  const add = (id: string, split: string, kind: GateRule['kind'], rule: string, compute: () => { value: string; ok: boolean } | null) => {
    const r = a.splits[split] && a.splits[split]!.requests > 0 ? compute() : null;
    const verdict: Verdict = r === null ? 'N/A' : kind === 'veto' ? (r.ok ? 'CLEAR' : 'VETO') : r.ok ? 'PASS' : 'FAIL';
    rules.push({ id, split, kind, rule, value: r?.value ?? 'no graded requests', verdict });
  };
  const h = 'hard';
  add('P1', h, 'pass', 'E10-E8 placementSense Δ ≥ +0.30', () => { const d = pair(h, 'E10-E8')!.dims.placementSense.delta; return { value: `Δ ${d}`, ok: d >= 0.3 }; });
  add('P2a', h, 'pass', 'E10 CRAMPED count ≤ E9 count + 3', () => { const t = pair(h, 'E10-E9')!.tags.CRAMPED; return { value: `E10 ${t.a}, E9 ${t.b}`, ok: t.a <= t.b + 3 }; });
  add('P2b', h, 'pass', 'E10-E9 CRAMPED exact McNemar, one-sided: not (pAWorse < 0.1)', () => {
    const t = pair(h, 'E10-E9')!.tags.CRAMPED;
    return { value: `E10 only ${t.aOnly}, E9 only ${t.bOnly}, pAWorse ${t.pAWorse}`, ok: !(t.pAWorse < 0.1) };
  });
  add('P3', h, 'pass', 'BLOCKS_DOOR: E10 count ≤ E8 count', () => { const t = pair(h, 'E10-E8')!.tags.BLOCKS_DOOR; return { value: `E10 ${t.a}, E8 ${t.b}`, ok: t.a <= t.b }; });
  add('P4', h, 'pass', 'E10-E9 placementSense Δ ≥ 0', () => { const d = pair(h, 'E10-E9')!.dims.placementSense.delta; return { value: `Δ ${d}`, ok: d >= 0 }; });
  add('V1', h, 'veto', 'MISSING_ESSENTIAL: E10 count > E9 count + 3', () => { const t = pair(h, 'E10-E9')!.tags.MISSING_ESSENTIAL; return { value: `E10 ${t.a}, E9 ${t.b}`, ok: !(t.a > t.b + 3) }; });
  add('V2', h, 'veto', 'briefFidelity E10-E9 Δ ≤ −0.3', () => { const d = pair(h, 'E10-E9')!.dims.briefFidelity.delta; return { value: `Δ ${d}`, ok: !(d <= -0.3) }; });
  add('V3a', h, 'veto', 'overall E10-E8 Δ ≤ −0.3', () => { const d = pair(h, 'E10-E8')!.dims.overall.delta; return { value: `Δ ${d}`, ok: !(d <= -0.3) }; });
  add('V3b', h, 'veto', 'overall E10-E9 Δ ≤ −0.3', () => { const d = pair(h, 'E10-E9')!.dims.overall.delta; return { value: `Δ ${d}`, ok: !(d <= -0.3) }; });
  const v = 'validation';
  add('H1', v, 'held-out', 'E10-E8 placementSense Δ > 0', () => { const d = pair(v, 'E10-E8')!.dims.placementSense.delta; return { value: `Δ ${d}`, ok: d > 0 }; });
  add('H2', v, 'held-out', 'E10 CRAMPED count ≤ E9 count', () => { const t = pair(v, 'E10-E9')!.tags.CRAMPED; return { value: `E10 ${t.a}, E9 ${t.b}`, ok: t.a <= t.b }; });
  const of = (kind: GateRule['kind'], bad: Verdict) => {
    const rs = rules.filter((r) => r.kind === kind);
    return rs.some((r) => r.verdict === 'N/A') ? null : !rs.some((r) => r.verdict === bad);
  };
  const vetoClear = of('veto', 'VETO');
  return { applicable: true, inconclusive: a.inconclusive, rules, passed: of('pass', 'FAIL'), vetoed: vetoClear === null ? null : !vetoClear, heldOut: of('held-out', 'FAIL') };
}

const f = (n: number, d = 2): string => (Number.isNaN(n) ? '-' : n.toFixed(d));
const p = (n: number): string => (n < 0.001 ? n.toExponential(1) : n.toFixed(3));
const signed = (n: number, d = 2): string => (Number.isNaN(n) ? '-' : `${n >= 0 ? '+' : ''}${n.toFixed(d)}`);

function renderBlock(out: string[], arms: readonly string[], s: Block): void {
  out.push('| pairing | score | mean A | mean B | paired Δ | SD | SE | win / tie / loss | sign test p |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of s.pairings) for (const k of SCORE_KEYS) {
    const d = r.dims[k];
    out.push(`| ${r.pairing} | ${k} | ${f(d.meanA)} | ${f(d.meanB)} | ${signed(d.delta, 3)} | ${f(d.sd)} | ${f(d.se, 3)} | ${d.wins} / ${d.ties} / ${d.losses} | ${p(d.signP)} |`);
  }
  out.push('', `| tag (renders out of ${s.requests}) | ${arms.join(' | ')} |`, `| --- | ${arms.map(() => '---').join(' | ')} |`);
  for (const t of ISSUES) out.push(`| ${t} | ${arms.map((arm) => s.tags[arm]![t]).join(' | ')} |`);
  out.push('', '| pairing | tag | A | B | A only | B only | McNemar exact p (two-sided) | p (A worse, one-sided) |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of s.pairings) for (const t of TRACKED_TAGS) {
    const m = r.tags[t];
    out.push(`| ${r.pairing} | ${t} | ${m.a} | ${m.b} | ${m.aOnly} | ${m.bOnly} | ${p(m.pTwoSided)} | ${p(m.pAWorse)} |`);
  }
}

export function renderArmsReport(a: ArmsAnalysis): string {
  const out: string[] = [`# Judge merge (${a.rubric}; arms ${a.arms.join(', ')})`, ''];
  out.push(`graded ${a.coverage.k}/${a.coverage.n}${a.inconclusive ? ' (inconclusive: incomplete)' : ''}; batches ${a.batches.accepted}/${a.batches.total} accepted`
    + `${a.batches.rejected.length ? `, rejected ${a.batches.rejected.map((r) => `${r.batch} ${r.reason}`).join(', ')}` : ''}${a.batches.missing.length ? `, missing ${a.batches.missing.join(', ')}` : ''}`);
  out.push(`anchors (mean abs deviation): good ${f(a.anchors.good)}, bad ${f(a.anchors.bad)}`);
  out.push('', '| arm | duplicate pairs | mean abs diff overall / placement / fidelity / style | per-cell SD overall |', '| --- | --- | --- | --- |');
  for (const arm of a.arms) {
    const d = a.duplicates[arm]!;
    out.push(`| ${arm} | ${d.pairs} | ${f(d.meanAbsDiff.overall)} / ${f(d.meanAbsDiff.placementSense)} / ${f(d.meanAbsDiff.briefFidelity)} / ${f(d.meanAbsDiff.styleCoherence)} | ${f(d.perCellSdOverall)} |`);
  }
  const gates = round3Gates(a);
  if (gates.applicable) {
    out.push('', `## round3Gates (spec 6, unrounded${gates.inconclusive ? '; INCONCLUSIVE: incomplete grading' : ''})`, '');
    out.push(`pass: ${gates.passed === null ? 'N/A' : gates.passed ? 'PASS' : 'FAIL'}; vetoes: ${gates.vetoed === null ? 'N/A' : gates.vetoed ? 'VETO' : 'CLEAR'}; held-out: ${gates.heldOut === null ? 'N/A' : gates.heldOut ? 'PASS' : 'FAIL (overfitting: blocks acceptance)'}`, '');
    out.push('| id | split | rule | value | verdict |', '| --- | --- | --- | --- | --- |');
    for (const r of gates.rules) out.push(`| ${r.id} | ${r.split} | ${r.rule} | ${r.value} | ${r.verdict} |`);
  }
  for (const [split, s] of Object.entries(a.splits)) {
    out.push('', `## ${split}: ${s.requests} requests with every arm graded`, '');
    if (s.leftOut) out.push(`left out at render (an arm missing): ${s.leftOut.total}; only one arm missing: ${a.arms.map((arm) => `${arm} ${s.leftOut!.armOnly[arm]}`).join(', ')}; several arms missing: ${s.leftOut.several}`, '');
    renderBlock(out, a.arms, s);
    out.push('', '| pairing | null control: byte-identical render pairs | Δ placement | Δ overall | Δ fidelity |', '| --- | --- | --- | --- | --- |');
    for (const r of s.pairings) {
      const n = r.nullControl;
      out.push(n ? `| ${r.pairing} | ${n.pairs} | ${signed(n.dims.placementSense)} | ${signed(n.dims.overall)} | ${signed(n.dims.briefFidelity)} |` : `| ${r.pairing} | unavailable (no render sha) | - | - | - |`);
    }
    if (s.warning) {
      out.push('', `| arm | ${OVER_CAPACITY} renders | share | CRAMPED among warned (precision) | warned among CRAMPED |`, '| --- | --- | --- | --- | --- |');
      for (const arm of a.arms) {
        const w = s.warning[arm]!;
        out.push(`| ${arm} | ${w.warned} | ${f(s.requests === 0 ? NaN : w.warned / s.requests)} | ${w.crampedWarned} (${f(w.precision)}) | ${w.crampedWarned}/${w.cramped} (${f(w.recall)}) |`);
      }
    }
    if (s.tight) {
      out.push('', `### ${split}, tight rooms (decided by ${s.tight.from}'s cell, applied to every arm): ${s.tight.tight.requests} requests`, '');
      renderBlock(out, a.arms, s.tight.tight);
      out.push('', `### ${split}, other rooms: ${s.tight.other.requests} requests${s.tight.unknown ? ` (${s.tight.unknown} without a tight decision)` : ''}`, '');
      renderBlock(out, a.arms, s.tight.other);
    }
  }
  if (a.retest.length) {
    out.push('', '## Test-retest against earlier rounds (same captured scene, joined by cell key; this round minus then)', '');
    out.push('| earlier round | arms | matched | Δ placement | Δ overall | Δ fidelity | Δ style | equal placement / overall | CRAMPED both / now only / then only |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const r of a.retest) {
      out.push(`| ${r.dir} | ${r.arm} vs ${r.historyArm} | ${r.matched} | ${signed(r.dims.placementSense.meanDiff, 3)} | ${signed(r.dims.overall.meanDiff, 3)} | ${signed(r.dims.briefFidelity.meanDiff, 3)} | ${signed(r.dims.styleCoherence.meanDiff, 3)} | ${f(r.dims.placementSense.equal)} / ${f(r.dims.overall.equal)} | ${r.cramped.both} / ${r.cramped.nowOnly} / ${r.cramped.thenOnly} |`);
    }
  }
  return `${out.join('\n')}\n`;
}

/** Reads a judge directory's key and its schema-valid outbox files (sorted by name); invalid files are listed. */
export function readJudgeDir(dir: string): { key: ArmsKey; outputs: JudgeBatchOutput[]; invalidFiles: string[] } {
  const key = JSON.parse(readFileSync(join(dir, 'key.json'), 'utf8')) as ArmsKey;
  const outputs: JudgeBatchOutput[] = [];
  const invalidFiles: string[] = [];
  const outbox = join(dir, 'outbox');
  for (const name of existsSync(outbox) ? readdirSync(outbox).filter((n) => n.endsWith('.json')).sort() : []) {
    try {
      const parsed = JudgeBatchOutputSchema.safeParse(JSON.parse(readFileSync(join(outbox, name), 'utf8')));
      if (parsed.success) outputs.push(parsed.data); else invalidFiles.push(name);
    } catch { invalidFiles.push(name); }
  }
  return { key, outputs, invalidFiles };
}

/**
 * Reads a judge directory (`key.json`, `outbox/*.json`, `inbox/<id>.txt` for keys without render shas) and analyses it. `retest`
 * joins `arm` (default E8, or `baseline` on a two-arm key) with each earlier round's `historyArm` (default `baseline`) by cell key (read-only).
 */
export function analyseJudgeDir(dir: string, options: { retestDirs?: readonly string[]; arm?: string; historyArm?: string } = {}): { analysis: ArmsAnalysis; invalidFiles: string[] } {
  const { key, outputs, invalidFiles } = readJudgeDir(dir);
  const inbox = join(dir, 'inbox');
  const shaOf = (id: string) => (existsSync(join(inbox, `${id}.txt`)) ? sha256(readFileSync(join(inbox, `${id}.txt`), 'utf8')) : undefined);
  const analysis = analyseArms(outputs, key, shaOf);
  if (options.retestDirs?.length) {
    const now = gradesByCell(outputs, key);
    analysis.retest = options.retestDirs.map((d) => {
      const h = readJudgeDir(d);
      return retest(now, options.arm ?? (analysis.arms.includes('E8') ? 'E8' : 'baseline'), gradesByCell(h.outputs, h.key), options.historyArm ?? 'baseline', d);
    });
  }
  return { analysis, invalidFiles };
}
