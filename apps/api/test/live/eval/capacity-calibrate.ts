import { layoutQuality, solveLayout } from '@keyif/scene-engine';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bandOf, CAPACITY_BAND_EDGES, CAPACITY_BANDS, isFloorObjectCategory, roomCapacity, type CapacityBand, type CapacityRule } from '../../../src/ai/propose/capacity';
import { densityCapFor } from '../../../src/ai/propose/density';
import { armMeta, fixedSceneOf, plannedSlotsOf, simulateCapacity } from './capacity-sim';
import { crampedCrossTab } from './cramped-crosstab';
import { flags, REGISTERED_CRAMPED_PROXY } from './cramped-proxy';
import { frozenBriefIndex, simulateDensity, type BriefIndex } from './density-sim';
import { sha256 } from './hash';
import { deserialiseLayoutInput, loadCorpus } from './layout-capture';
import { briefEssentials, replayRuns } from './layout-replay';
import { runDir } from './out-dir';

/**
 * AI-07 E10e-a (spec 4.6.5.1, re-review R3, Q16, Q17): the $0 calibration of `CAPACITY_RULE`.
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/capacity-calibrate.ts [--out <dir>] [--scan 1.5:6:0.25] [--no-scan]
 *
 * Per input of `e9e-*` and `e9c0-*` (frozen brief index): `usableFloorM2` (`roomCapacity`), the planned floor-object instance
 * count (the frozen brief's plan, the guard's unit) and the registered CRAMPED proxy on the E9 arm (`e9e`: the captured result;
 * `e9c0`: the working tree with the simulated density drop, no importance). Inputs without a brief match are left out (counted).
 *
 * The band rule (frozen before P2): band edges 0-8, 8-12, 12-18, 18-26, 26+ m². Per band the reference rate is the proxy rate of
 * the band's core inputs whose planned count equals the band's core median (the lower median); the band's N is the largest
 * planned count whose proxy rate over the band's inputs with exactly that count (hard and core pooled) does not exceed the
 * reference (no such count: the smallest count present). A band with fewer than 5 distinct rooms (`templateKey`) takes N by
 * interpolation from its nearest valid neighbours (rounded down; one side only: that neighbour). N is then made non-decreasing by
 * pool-adjacent-violators (weights: inputs per band; pooled values rounded down).
 *
 * Fallback (single parameter), when two or more bands have fewer than 5 rooms or the monotone fit changes more than one band:
 * `N = floor(usableFloorM2 / a)`, `a` the smallest value of the scan whose emulated G1 arm (`layout-replay --capacity g1
 * emulated`) meets the proxy gate on the primary hard suite (`e9e-hs`, −30% against the E9 arm, which is the captured arm);
 * `e9c0-hs` is reported beside it. Each band's judge CRAMPED rate (`judge-history`, `e9c0-hs` renders) is reported next to its
 * proxy rate; a band where they differ by more than 2× is flagged, not refitted.
 */

export const CORPORA = {
  e9e: ['e9e-ta', 'e9e-tb', 'e9e-v', 'e9e-hs'],
  e9c0: ['e9c0-ta', 'e9c0-tb', 'e9c0-v', 'e9c0-hs'],
} as const;
export const MIN_ROOMS = 5;
export const PROXY_GATE = -0.3;

export interface CalibrationRow {
  corpus: 'e9e' | 'e9c0'; runId: string; cellKey: string; briefId: string; templateKey: string; repeat: number;
  set: 'core' | 'hard'; usableFloorM2: number; band: CapacityBand; planned: number; proxy: boolean;
  /**
   * AI-07 E10e-c (spec 4.6.4.1): requested floor-object instances, emulated (slots that are `mustHave` or of an eval-essential
   * category, a stand-in for `named`). Optional so rows written before E10e-c still read.
   */
  requested?: number;
}

export interface BandFit {
  band: CapacityBand; inputs: number; core: number; hard: number; rooms: number; roomsList: string[];
  coreMedian: number | null; reference: number | null;
  /** Proxy rate per planned count (pooled), `count: [flagged, inputs]`. */
  byCount: Record<number, [number, number]>;
  raw: number | null; interpolated: boolean; monotone: number | null;
}

const lowerMedian = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[(s.length - 1) >> 1]!;
};

/** Pool-adjacent-violators for a non-decreasing fit (weighted means). */
export function pav(values: readonly number[], weights: readonly number[]): number[] {
  const blocks: { v: number; w: number; n: number }[] = [];
  values.forEach((v, i) => {
    blocks.push({ v, w: Math.max(weights[i] ?? 1, 1e-9), n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2]!.v > blocks[blocks.length - 1]!.v + 1e-12) {
      const b = blocks.pop()!, a = blocks.pop()!;
      blocks.push({ v: (a.v * a.w + b.v * b.w) / (a.w + b.w), w: a.w + b.w, n: a.n + b.n });
    }
  });
  return blocks.flatMap((b) => Array<number>(b.n).fill(b.v));
}

/** The band rule of the module comment over `rows`. */
export function fitBands(rows: readonly CalibrationRow[]): { bands: BandFit[]; fallback: { triggered: boolean; thinBands: number; monotoneChanged: number; reason: string } } {
  const bands: BandFit[] = CAPACITY_BANDS.map((band) => {
    const in_ = rows.filter((r) => r.band === band);
    const core = in_.filter((r) => r.set === 'core');
    const roomsList = [...new Set(in_.map((r) => r.templateKey))].sort();
    const coreMedian = lowerMedian(core.map((r) => r.planned));
    const atMedian = core.filter((r) => r.planned === coreMedian);
    const reference = atMedian.length ? atMedian.filter((r) => r.proxy).length / atMedian.length : null;
    const byCount: Record<number, [number, number]> = {};
    for (const r of in_) {
      const c = byCount[r.planned] ?? [0, 0];
      byCount[r.planned] = [c[0] + (r.proxy ? 1 : 0), c[1] + 1];
    }
    const counts = Object.keys(byCount).map(Number).sort((a, b) => a - b);
    let raw: number | null = null;
    if (reference !== null) {
      const ok = counts.filter((k) => byCount[k]![0] / byCount[k]![1] <= reference + 1e-12);
      raw = ok.length ? Math.max(...ok) : counts[0] ?? null;
    }
    return { band, inputs: in_.length, core: core.length, hard: in_.length - core.length, rooms: roomsList.length, roomsList, coreMedian, reference, byCount, raw, interpolated: false, monotone: null };
  });
  const valid = (b: BandFit) => b.rooms >= MIN_ROOMS && b.raw !== null;
  const values: (number | null)[] = bands.map((b) => (valid(b) ? b.raw : null));
  bands.forEach((b, i) => {
    if (values[i] !== null) return;
    let lo = i - 1, hi = i + 1;
    while (lo >= 0 && values[lo] === null) lo--;
    while (hi < bands.length && values[hi] === null) hi++;
    const l = lo >= 0 ? (values[lo] as number) : null, h = hi < bands.length ? (values[hi] as number) : null;
    const v = l !== null && h !== null ? Math.floor(l + ((h - l) * (i - lo)) / (hi - lo)) : (l ?? h);
    b.interpolated = true;
    b.raw = v;
  });
  const fitted = bands.every((b) => b.raw !== null) ? pav(bands.map((b) => b.raw!), bands.map((b) => b.inputs)).map((v) => Math.floor(v + 1e-9)) : bands.map(() => null);
  let monotoneChanged = 0;
  bands.forEach((b, i) => {
    b.monotone = fitted[i] ?? null;
    if (b.monotone !== b.raw) monotoneChanged++;
  });
  const thinBands = bands.filter((b) => b.rooms < MIN_ROOMS).length;
  const reasons = [
    ...(thinBands >= 2 ? [`${thinBands} bands have fewer than ${MIN_ROOMS} rooms`] : []),
    ...(monotoneChanged > 1 ? [`the monotone fit changes ${monotoneChanged} bands`] : []),
    ...(bands.some((b) => b.monotone === null) ? ['a band has no value'] : []),
  ];
  return { bands, fallback: { triggered: reasons.length > 0, thinBands, monotoneChanged, reason: reasons.join('; ') || 'none' } };
}

/** Per-input rows of both corpora (the E9 arm's proxy; `e9c0` solves the working tree with the density drop). */
export function calibrationRows(index: BriefIndex, env: NodeJS.ProcessEnv = process.env): { rows: CalibrationRow[]; unmatched: number } {
  const rows: CalibrationRow[] = [];
  const essentialsOf = briefEssentials();
  let unmatched = 0;
  for (const corpus of ['e9e', 'e9c0'] as const) {
    const loaded = loadCorpus(CORPORA[corpus].map((runId) => ({ runId, dir: runDir(runId, env) })));
    for (const entry of loaded.entries) {
      const capture = entry.capture;
      const meta = index.metaOf(capture);
      if (meta.match === 'none') { unmatched++; continue; }
      const input = deserialiseLayoutInput(capture.input);
      const usableFloorM2 = roomCapacity(input.room, fixedSceneOf(input), input.products).usableFloorM2;
      const planned = plannedSlotsOf(capture, meta).plannedFloorItems;
      const essentials = essentialsOf.get(capture.briefId) ?? [];
      const emulated = plannedSlotsOf(capture, armMeta(capture, meta, essentials, 'emulated'));
      const requested = emulated.pinnedFloor + emulated.slots.reduce((n, sl) => n + (sl.exempt && isFloorObjectCategory(sl.category) ? sl.count : 0), 0);
      let quality;
      if (corpus === 'e9e') quality = layoutQuality(input, capture.result);
      else {
        const dense = simulateDensity(capture, deserialiseLayoutInput(capture.input), meta).input;
        quality = layoutQuality(dense, solveLayout(dense));
      }
      rows.push({
        corpus, runId: entry.runId, cellKey: capture.cellKey, briefId: capture.briefId, templateKey: capture.templateKey, repeat: capture.repeat,
        set: capture.split === 'hard' ? 'hard' : 'core', usableFloorM2, band: bandOf(usableFloorM2),
        planned, requested, proxy: flags(REGISTERED_CRAMPED_PROXY, { quality, cap: densityCapFor(meta.roomType), estimate: null }),
      });
    }
  }
  return { rows, unmatched };
}

/** AI-07 E10e-c (spec 4.6.4.1): the warning and tight-room re-fit. */
export const WARNING_CORE_SHARE_MAX = 0.15;
export const TIGHT_CORE_SHARE_MAX = 0.4;

export interface WarningPoint {
  a: number;
  /** Judge (E8 renders): confusion of "requested > N" against CRAMPED. */
  judge: { tp: number; fp: number; fn: number; tn: number; balancedAccuracy: number | null; precision: number | null; recall: number | null };
  /** Registered proxy (E9 arm of every hard row): the same confusion. */
  proxy: { tp: number; fp: number; fn: number; tn: number; balancedAccuracy: number | null; precision: number | null; recall: number | null };
  /** Warning firing share per set (pooled e9e + e9c0 rows), and the distinct rooms behind the firing core rows. */
  share: { core: number; hard: number; coreRooms: number; hardRooms: number };
  /** Tight rule (planned > N, or usable < 12 m²): firing share on core. */
  tightCore12: number; tightCore8: number;
}

const confusionOf = (pairs: readonly { fire: boolean; truth: boolean }[]) => {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const p of pairs) { if (p.fire && p.truth) tp++; else if (p.fire) fp++; else if (p.truth) fn++; else tn++; }
  const r = (a: number, b: number) => (b ? a / b : null);
  const recall = r(tp, tp + fn), spec = r(tn, tn + fp);
  return { tp, fp, fn, tn, precision: r(tp, tp + fp), recall, balancedAccuracy: recall === null || spec === null ? null : (recall + spec) / 2 };
};

const nOf = (row: CalibrationRow, a: number) => Math.max(0, Math.floor(row.usableFloorM2 / a + 1e-9));

/**
 * One scan point: the warning fires when the requested floor instances exceed N = floor(usable / a); the tight rule when all
 * planned floor instances exceed N or the usable floor is below the threshold. `judged`: E8 renders (cellKey of an `e9c0-hs` row,
 * CRAMPED tag), duplicates excluded.
 */
export function warningPoint(rows: readonly CalibrationRow[], judged: readonly { cellKey: string; cramped: boolean }[], a: number): WarningPoint {
  const byCell = new Map(rows.filter((r) => r.corpus === 'e9c0').map((r) => [r.cellKey, r]));
  const fires = (r: CalibrationRow) => (r.requested ?? 0) > nOf(r, a);
  const judge = confusionOf(judged.flatMap((j) => { const r = byCell.get(j.cellKey); return r ? [{ fire: fires(r), truth: j.cramped }] : []; }));
  const hard = rows.filter((r) => r.set === 'hard'), core = rows.filter((r) => r.set === 'core');
  const proxy = confusionOf(hard.map((r) => ({ fire: fires(r), truth: r.proxy })));
  const rooms = (list: readonly CalibrationRow[]) => new Set(list.filter(fires).map((r) => r.templateKey)).size;
  const tight = (edge: number) => core.filter((r) => r.planned > nOf(r, a) || r.usableFloorM2 < edge).length / Math.max(1, core.length);
  return {
    a, judge, proxy,
    share: { core: core.filter(fires).length / Math.max(1, core.length), hard: hard.filter(fires).length / Math.max(1, hard.length), coreRooms: rooms(core), hardRooms: rooms(hard) },
    tightCore12: tight(CAPACITY_BAND_EDGES[2]!), tightCore8: tight(CAPACITY_BAND_EDGES[1]!),
  };
}

/** The choice of spec 4.6.4.1: best judge balanced accuracy with core firing ≤ 15% (ties: larger a, i.e. fewer warnings). */
export function chooseWarning(points: readonly WarningPoint[]): { point: WarningPoint | null; tightFloorM2: number | null } {
  const ok = points.filter((p) => p.share.core <= WARNING_CORE_SHARE_MAX + 1e-12 && p.judge.balancedAccuracy !== null);
  const point = ok.reduce<WarningPoint | null>((best, p) => (!best || p.judge.balancedAccuracy! > best.judge.balancedAccuracy! + 1e-12
    || (Math.abs(p.judge.balancedAccuracy! - best.judge.balancedAccuracy!) <= 1e-12 && p.a > best.a) ? p : best), null);
  if (!point) return { point: null, tightFloorM2: null };
  return { point, tightFloorM2: point.tightCore12 > TIGHT_CORE_SHARE_MAX + 1e-12 ? CAPACITY_BAND_EDGES[1]! : CAPACITY_BAND_EDGES[2]! };
}

const f = (n: number | null | undefined, d = 3): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : n.toFixed(d));
const table = (head: string[], rows: (string | number)[][]): string =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

export interface ScanPoint {
  a: number;
  hard: Record<'e9e' | 'e9c0', { e9: number; arm: number; change: number | null; inputs: number }>;
  coreActed: { e9e: number; inputs: number };
}

/** One emulated-arm replay of a hard suite with `N = floor(usable / a)`; `density` for `e9c0`. */
function hardProxy(runId: string, a: number | null, density: boolean, briefIndex: ReturnType<typeof frozenBriefIndex>, env: NodeJS.ProcessEnv) {
  const rule: CapacityRule | undefined = a === null ? undefined : { kind: 'perItem', a };
  const s = replayRuns([runId], { density, briefIndex, ...(a === null ? {} : { capacity: { arm: 'emulated' as const, rule } }) }, env);
  return { arm: s.splits.all!.candidate.crampedProxy, baseline: s.splits.all!.baseline.crampedProxy, inputs: s.inputs };
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const args = process.argv.slice(2);
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const out = resolve(value('--out') ?? join(process.cwd(), 'capacity-calibration'));
  mkdirSync(out, { recursive: true });
  const frozen = frozenBriefIndex();
  const { rows, unmatched } = calibrationRows(frozen.index);
  writeFileSync(join(out, 'rows.json'), JSON.stringify(rows, null, 1));
  const fit = fitBands(rows);
  const lines: string[] = ['# AI-07 E10e-a capacity calibration', ''];
  lines.push(`frozen brief index ${frozen.files} files, list sha256 ${frozen.manifestSha256}; rows ${rows.length} (e9e ${rows.filter((r) => r.corpus === 'e9e').length}, e9c0 ${rows.filter((r) => r.corpus === 'e9c0').length}), no brief match ${unmatched}, legacy opening-plan matches ${frozen.index.legacyMatches}; rows sha256 ${sha256(JSON.stringify(rows)).slice(0, 16)}`, '');
  lines.push('## Band rule', '');
  lines.push(table(['band', 'inputs (core/hard)', 'rooms', 'core median planned', 'reference rate', 'proxy rate by planned count (flagged/inputs)', 'raw N', 'interpolated', 'monotone N'],
    fit.bands.map((b) => [b.band, `${b.inputs} (${b.core}/${b.hard})`, b.rooms, b.coreMedian ?? '-', f(b.reference), Object.entries(b.byCount).map(([k, [x, n]]) => `${k}:${x}/${n}`).join(' '), b.raw ?? '-', b.interpolated ? 'yes' : 'no', b.monotone ?? '-'])), '');
  lines.push(`rooms per band: ${fit.bands.map((b) => `${b.band} [${b.roomsList.join(', ')}]`).join('; ')}`, '');
  lines.push(`fallback: ${fit.fallback.triggered ? `TRIGGERED (${fit.fallback.reason})` : 'not triggered'}`, '');
  // Judge check (Q17): e9c0-hs renders of the committed judge history, per band.
  const cross = crampedCrossTab(['e9c0-hs'], frozen.index);
  const bandOfCell = new Map(rows.filter((r) => r.corpus === 'e9c0').map((r) => [r.cellKey, r.band]));
  const judged = cross.renders.filter((r) => !r.duplicate);
  lines.push('## Judge check per band (judge-history e9c0-hs renders, duplicates excluded)', '');
  lines.push(table(['band', 'renders', 'judge CRAMPED rate', 'proxy rate', 'flag (> 2x apart)'], CAPACITY_BANDS.map((band) => {
    const rs = judged.filter((r) => bandOfCell.get(r.cellKey) === band);
    const j = rs.length ? rs.filter((r) => r.cramped).length / rs.length : null;
    const p = rs.length ? rs.filter((r) => flags(REGISTERED_CRAMPED_PROXY, r)).length / rs.length : null;
    const flag = j !== null && p !== null && (j === 0 ? p > 0 : p === 0 ? j > 0 : Math.max(j / p, p / j) > 2);
    return [band, rs.length, f(j), f(p), flag ? 'FLAG' : '-'];
  })), '');
  if (args.includes('--warning')) {
    // AI-07 E10e-c (spec 4.6.4.1): E8 renders (both judge rounds' captured baseline arm), duplicates excluded.
    const e8 = judged.filter((r) => r.arm === 'baseline').map((r) => ({ cellKey: r.cellKey, cramped: r.cramped }));
    const points: WarningPoint[] = [];
    for (let a = 1.5; a <= 6 + 1e-9; a = Math.round((a + 0.25) * 1000) / 1000) points.push(warningPoint(rows, e8, a));
    const choice = chooseWarning(points);
    writeFileSync(join(out, 'warning.json'), JSON.stringify({ e8Renders: e8.length, points, choice: choice.point ? { a: choice.point.a, tightFloorM2: choice.tightFloorM2 } : null }, null, 1));
    lines.push(`## Warning and tight re-fit (E10e-c, spec 4.6.4.1): ${e8.length} E8 judge renders`, '');
    lines.push(table(['a', 'judge BA (P / R)', 'proxy BA (P / R)', 'warning core share (rooms)', 'warning hard share (rooms)', 'tight core share (12 / 8 m²)'],
      points.map((p) => [p.a, `${f(p.judge.balancedAccuracy)} (${f(p.judge.precision)} / ${f(p.judge.recall)})`, `${f(p.proxy.balancedAccuracy)} (${f(p.proxy.precision)} / ${f(p.proxy.recall)})`,
        `${f(p.share.core)} (${p.share.coreRooms})`, `${f(p.share.hard)} (${p.share.hardRooms})`, `${f(p.tightCore12)} / ${f(p.tightCore8)}`])), '');
    lines.push(`chosen: ${choice.point ? `a = ${choice.point.a}, TIGHT_FLOOR_M2 = ${choice.tightFloorM2}` : 'NONE (no a keeps the warning at <= 15% of core)'}`, '');
  }
  const scanArg = args.includes('--no-scan') ? null : value('--scan') ?? '1.5:6:0.25';
  if (scanArg && fit.fallback.triggered) {
    const [lo, hi, step] = scanArg.split(':').map(Number) as [number, number, number];
    // E9 arms: e9e-hs is its captured arm (the replay's baseline); e9c0-hs is the working tree with the density drop. Every G1 arm
    // runs with importance filled, so its change against E9 includes the E10b importance effect (review finding 3): the E10b arms
    // (importance, no guard) are reported beside it.
    const e9c0 = hardProxy('e9c0-hs', null, true, frozen, process.env);
    const e10b = { e9e: hardImportance('e9e-hs', false, frozen, process.env), e9c0: hardImportance('e9c0-hs', true, frozen, process.env) };
    const core = loadCoreE9e();
    const points: ScanPoint[] = [];
    for (let a = lo; a <= hi + 1e-9; a = Math.round((a + step) * 1000) / 1000) {
      const x = hardProxy('e9e-hs', a, false, frozen, process.env);
      const y = hardProxy('e9c0-hs', a, true, frozen, process.env);
      // The guard acts (plan level) in a core input when its optional floor instances exceed max(0, N - E): computed in the replay.
      const acted = coreActed(a, frozen, core);
      points.push({
        a,
        hard: {
          e9e: { e9: x.baseline, arm: x.arm, change: x.baseline ? x.arm / x.baseline - 1 : null, inputs: x.inputs },
          e9c0: { e9: e9c0.arm, arm: y.arm, change: e9c0.arm ? y.arm / e9c0.arm - 1 : null, inputs: y.inputs },
        },
        coreActed: { e9e: acted.acted, inputs: acted.inputs },
      });
      process.stderr.write(`a ${a}: e9e-hs ${x.baseline} -> ${x.arm}, e9c0-hs ${e9c0.arm} -> ${y.arm}, core acted ${acted.acted}/${acted.inputs}\n`);
    }
    writeFileSync(join(out, 'scan.json'), JSON.stringify(points, null, 1));
    const chosen = points.find((p) => p.hard.e9e.change !== null && p.hard.e9e.change <= PROXY_GATE + 1e-12);
    lines.push('## Fallback scan (emulated G1 arm, N = floor(usable / a))', '');
    lines.push(`E10b arms (importance filled, no guard): e9e-hs ${e10b.e9e}, e9c0-hs ${e10b.e9c0}. The change columns are vs E9 and include the importance fill.`, '');
    lines.push(table(['a (m² per item)', 'e9e-hs proxy E9 -> G1', 'change vs E9 (incl. importance fill)', 'e9c0-hs proxy E9 -> G1', 'change vs E9 (incl. importance fill)', 'core inputs where the guard acts (e9e)'],
      points.map((p) => [p.a, `${p.hard.e9e.e9} -> ${p.hard.e9e.arm}`, f(p.hard.e9e.change), `${p.hard.e9c0.e9} -> ${p.hard.e9c0.arm}`, f(p.hard.e9c0.change), `${p.coreActed.e9e}/${p.coreActed.inputs} (${f(p.coreActed.e9e / p.coreActed.inputs)})`])), '');
    lines.push(`chosen a: ${chosen ? chosen.a : 'NONE in the scan meets the e9e-hs proxy gate'}`, '');
  }
  writeFileSync(join(out, 'report.md'), `${lines.join('\n')}\n`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

/** The `e9e` core corpora (train + validation), loaded once for the scan (review finding 9). */
function loadCoreE9e() {
  return loadCorpus(CORPORA.e9e.filter((r) => r !== 'e9e-hs').map((runId) => ({ runId, dir: runDir(runId) })));
}

/** The hard-suite proxy of the E10b arm (importance filled, no guard). */
function hardImportance(runId: string, density: boolean, briefIndex: ReturnType<typeof frozenBriefIndex>, env: NodeJS.ProcessEnv): number {
  return replayRuns([runId], { density, importance: true, briefIndex }, env).splits.all!.candidate.crampedProxy;
}

/** Core inputs of `e9e` (train + validation) where the guard acts at `a` (plan level, no solve). */
function coreActed(a: number, frozen: ReturnType<typeof frozenBriefIndex>, corpus: ReturnType<typeof loadCoreE9e>): { acted: number; inputs: number } {
  const essentials = briefEssentials();
  let acted = 0, inputs = 0;
  for (const entry of corpus.entries) {
    const meta = frozen.index.metaOf(entry.capture);
    if (meta.match === 'none') continue;
    inputs++;
    const ess = essentials.get(entry.capture.briefId) ?? [];
    const sim = simulateCapacity(entry.capture, deserialiseLayoutInput(entry.capture.input), armMeta(entry.capture, meta, ess, 'emulated'), ess, { kind: 'perItem', a });
    if (sim.removedInstances > 0) acted++;
  }
  return { acted, inputs };
}
