import { layoutQuality, solveLayout, type LayoutInput, type LayoutResult } from '@keyif/scene-engine';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { densityCapFor } from '../../../src/ai/propose/density';
import { flags, PROXY_FAMILIES, proxyOf, type CrampedProxy, type ProxyInput } from './cramped-proxy';
import { simulateDensity, type BriefIndex } from './density-sim';
import { deserialiseLayoutInput, loadCorpus, type CorpusEntry } from './layout-capture';
import { armRender } from './layout-replay';
import { runDir } from './out-dir';

/**
 * AI-07 E10a2 (spec 4.3.6, review finding 9, Q11): the judge's CRAMPED tags of the committed judge history
 * (`judge-history/{e9,e9e}`: `key.json` + `outbox` of rounds 1 and 2 on `e9c0-hs`) cross-tabbed against code-scored proxies of
 * the judged scene, $0. Only the arms whose scenes the current tree rebuilds are used:
 * - round 1 and round 2 `baseline`: the captured E8 result (the same scenes tagged twice: a free test-retest);
 * - round 2 `candidate`: the working-tree solve with the simulated density drop (`--density`), which is the E9e solver (4.8).
 * Round 1's `candidate` (the E9d-era solver) is left out; no temporary worktree is built. With `inboxes` (the original judge
 * inbox of a round, outside the repo) every rebuilt render is compared with the text the judge saw.
 */

export type ArmSource = 'captured' | 'density';

export interface JudgeRound { name: string; arms: Record<string, ArmSource> }

export const JUDGE_ROUNDS: readonly JudgeRound[] = [
  { name: 'e9', arms: { baseline: 'captured' } },
  { name: 'e9e', arms: { baseline: 'captured', candidate: 'density' } },
];

export const JUDGE_HISTORY_DIR = resolve(__dirname, 'judge-history');

interface KeyEntry { kind: string; run?: string; cellKey?: string; pairId?: string; duplicate?: boolean }
interface Score { id: string; issues: string[]; placementSense: number }

export interface CrossRender extends ProxyInput {
  round: string; arm: string; id: string; cellKey: string; pairId: string; duplicate: boolean;
  cramped: boolean; placement: number;
  /** The rebuilt render equals the judged text (null without an inbox). */
  verified: boolean | null;
}

export interface Confusion { tp: number; fp: number; fn: number; tn: number; precision: number | null; recall: number | null; specificity: number | null; balancedAccuracy: number | null }

export function confusion(renders: readonly CrossRender[], proxy: CrampedProxy): Confusion {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const r of renders) {
    const p = flags(proxy, r);
    if (p && r.cramped) tp++; else if (p) fp++; else if (r.cramped) fn++; else tn++;
  }
  const ratio = (a: number, b: number) => (b ? a / b : null);
  const recall = ratio(tp, tp + fn), specificity = ratio(tn, tn + fp);
  return { tp, fp, fn, tn, precision: ratio(tp, tp + fp), recall, specificity, balancedAccuracy: recall === null || specificity === null ? null : (recall + specificity) / 2 };
}

/** The registration candidates (spec 4.5.2 trigger forms, walkway fixed at `YIELD_OPTIONS.walkwayM` 0.8), in tie order. */
export const REGISTRATION_CANDIDATES: readonly CrampedProxy[] = [
  proxyOf('walkway0.8|intrusion', 0.5), proxyOf('walkway', -0.8), proxyOf('intrusion', 0),
];
export const BALANCED_ACCURACY_GATE = 0.6;

export interface CrossTab {
  renders: CrossRender[];
  leftOut: string[];
  registration: { proxy: string | null; balancedAccuracy: number | null; rule: string };
  report: string;
}

interface ArmScene { input: LayoutInput; result: LayoutResult }

/** Reads the rounds, rebuilds the judged scenes from `hardRuns` (e9c0-hs) and scores every proxy (spec 4.3.6). */
export function crampedCrossTab(
  hardRuns: readonly string[], briefs: BriefIndex,
  options: { historyDir?: string; inboxes?: Readonly<Record<string, string>>; env?: NodeJS.ProcessEnv; rounds?: readonly JudgeRound[] } = {},
): CrossTab {
  const historyDir = options.historyDir ?? JUDGE_HISTORY_DIR;
  const corpus = loadCorpus(hardRuns.map((runId) => ({ runId, dir: runDir(runId, options.env) })));
  const byCell = new Map(corpus.entries.map((e) => [e.capture.cellKey, e]));
  const scenes = new Map<string, { entry: CorpusEntry; full: LayoutInput; arms: Partial<Record<ArmSource, ArmScene>>; cap: number; estimate: number }>();
  const sceneOf = (cellKey: string, source: ArmSource) => {
    const entry = byCell.get(cellKey);
    if (!entry) return null;
    let s = scenes.get(cellKey);
    if (!s) {
      const full = deserialiseLayoutInput(entry.capture.input);
      const meta = briefs.metaOf(entry.capture);
      const estimate = simulateDensity(entry.capture, deserialiseLayoutInput(entry.capture.input), meta, Infinity).drop.before;
      s = { entry, full, arms: {}, cap: densityCapFor(meta.roomType), estimate };
      scenes.set(cellKey, s);
    }
    if (!s.arms[source]) {
      if (source === 'captured') s.arms.captured = { input: s.full, result: entry.capture.result };
      else {
        const meta = briefs.metaOf(entry.capture);
        const input = simulateDensity(entry.capture, deserialiseLayoutInput(entry.capture.input), meta).input;
        s.arms.density = { input, result: solveLayout(input) };
      }
    }
    return { s, arm: s.arms[source]! };
  };
  const renders: CrossRender[] = [];
  const leftOut: string[] = [];
  for (const round of options.rounds ?? JUDGE_ROUNDS) {
    const dir = join(historyDir, round.name);
    const key = JSON.parse(readFileSync(join(dir, 'key.json'), 'utf8')) as { opaque: Record<string, KeyEntry>; arms: Record<string, string> };
    for (const arm of Object.keys(key.arms)) if (!round.arms[arm]) leftOut.push(`${round.name}/${arm} (${key.arms[arm]}; not rebuildable from the current tree)`);
    const seen = new Set<string>();
    const scores = readdirSync(join(dir, 'outbox')).filter((f) => f.endsWith('.json')).sort()
      .flatMap((f) => (JSON.parse(readFileSync(join(dir, 'outbox', f), 'utf8')) as { scores: Score[] }).scores);
    for (const sc of scores) {
      const k = key.opaque[sc.id];
      if (!k || k.kind !== 'cell' || !k.run || !k.cellKey || seen.has(sc.id)) continue;
      seen.add(sc.id);
      const source = round.arms[k.run];
      if (!source) continue;
      const got = sceneOf(k.cellKey, source);
      if (!got) throw new Error(`cramped cross-tab: ${round.name} cell ${k.cellKey.slice(0, 12)} is not in ${hardRuns.join(',')}`);
      const quality = layoutQuality(got.arm.input, got.arm.result);
      const inbox = options.inboxes?.[round.name];
      const file = inbox ? join(inbox, `${sc.id}.txt`) : null;
      const verified = file && existsSync(file) ? readFileSync(file, 'utf8') === armRender(got.s.entry, got.s.full, got.arm.result) : null;
      renders.push({
        round: round.name, arm: k.run, id: sc.id, cellKey: k.cellKey, pairId: k.pairId ?? '', duplicate: !!k.duplicate,
        cramped: sc.issues.includes('CRAMPED'), placement: sc.placementSense, verified,
        quality: { walkwayWidthM: quality.walkwayWidthM, useZoneIntrusions: quality.useZoneIntrusions, densityRatio: quality.densityRatio },
        cap: got.s.cap, estimate: got.s.estimate,
      });
    }
  }
  return { ...renderCrossTab(renders, leftOut, Object.keys(options.inboxes ?? {})), renders, leftOut };
}

const f = (n: number | null | undefined, d = 3): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : n.toFixed(d));
const table = (head: string[], rows: (string | number)[][]): string =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** Registration (spec 4.3.6): the best trigger form at balanced accuracy >= 0.6, else the Q11 cap + margin fallback, else none. */
export function registerProxy(renders: readonly CrossRender[]): CrossTab['registration'] {
  const best = (list: readonly CrampedProxy[]) => list
    .map((p) => ({ p, ba: confusion(renders, p).balancedAccuracy ?? -1 }))
    .reduce((a, b) => (b.ba > a.ba + 1e-12 ? b : a));
  const trigger = best(REGISTRATION_CANDIDATES);
  if (trigger.ba >= BALANCED_ACCURACY_GATE) {
    return { proxy: trigger.p.name, balancedAccuracy: trigger.ba, rule: 'best walkway/intrusion trigger form at balanced accuracy >= 0.6' };
  }
  const fam = PROXY_FAMILIES.find((x) => x.family === 'densityRatio-cap')!;
  const fallback = best(fam.thresholds.map((t) => proxyOf('densityRatio-cap', t)));
  if (fallback.ba >= BALANCED_ACCURACY_GATE) {
    return { proxy: fallback.p.name, balancedAccuracy: fallback.ba, rule: `Q11 fallback: no walkway/intrusion form reaches 0.6 (best ${f(trigger.ba)}); densityRatio above the cap plus a calibrated margin` };
  }
  return { proxy: null, balancedAccuracy: Math.max(trigger.ba, fallback.ba), rule: `none reaches 0.6 (trigger best ${f(trigger.ba)}, fallback best ${f(fallback.ba)}): E10d stops, report to the owner` };
}

export function renderCrossTab(renders: readonly CrossRender[], leftOut: readonly string[], checkedRounds: readonly string[] = []): Omit<CrossTab, 'renders' | 'leftOut'> {
  const out: string[] = ['## CRAMPED proxy cross-tab (AI-07 E10a2, spec 4.3.6)', ''];
  const main = renders.filter((r) => !r.duplicate);
  const groups = [...new Set(main.map((r) => `${r.round}/${r.arm}`))].sort();
  out.push(`renders (not duplicates): ${main.length} (${groups.map((g) => `${g} ${main.filter((r) => `${r.round}/${r.arm}` === g).length}`).join(', ')}); CRAMPED ${main.filter((r) => r.cramped).length}`);
  out.push(`left out: ${leftOut.join('; ') || '-'}`);
  const verified = renders.filter((r) => r.verified !== null);
  const mismatched = verified.filter((r) => !r.verified);
  if (verified.length) out.push(`rebuilt renders equal to the judged text: ${verified.length - mismatched.length}/${verified.length}${mismatched.length ? ` (MISMATCH: ${mismatched.map((r) => `${r.round}/${r.id}`).join(', ')})` : ''}`);
  if (checkedRounds.length) {
    const missing = renders.filter((r) => checkedRounds.includes(r.round) && r.verified === null);
    out.push(`renders without an inbox file in the checked rounds (${checkedRounds.join(', ')}): ${missing.length}`);
  }
  // Test-retest: the E8 scenes tagged in both rounds, and the duplicates inside a round.
  const e8 = (round: string) => new Map(main.filter((r) => r.round === round && r.arm === 'baseline').map((r) => [r.cellKey, r.cramped]));
  const r1 = e8('e9'), r2 = e8('e9e');
  const both = [...r1.keys()].filter((k) => r2.has(k));
  if (both.length) {
    const agree = both.filter((k) => r1.get(k) === r2.get(k)).length;
    const a = both.filter((k) => r1.get(k)).length / both.length, b = both.filter((k) => r2.get(k)).length / both.length;
    const pe = a * b + (1 - a) * (1 - b), po = agree / both.length;
    out.push(`E8 test-retest (same scenes, rounds 1 and 2): ${both.length} cells, CRAMPED ${both.filter((k) => r1.get(k)).length} / ${both.filter((k) => r2.get(k)).length}, agreement ${f(po)}, kappa ${f(pe < 1 ? (po - pe) / (1 - pe) : null)}`);
  }
  const dups = renders.filter((r) => r.duplicate);
  if (dups.length) {
    const orig = new Map(main.map((r) => [`${r.round}/${r.arm}/${r.cellKey}`, r.cramped]));
    const paired = dups.filter((d) => orig.has(`${d.round}/${d.arm}/${d.cellKey}`));
    out.push(`in-round duplicates: ${paired.length}, CRAMPED tag agreement ${paired.filter((d) => orig.get(`${d.round}/${d.arm}/${d.cellKey}`) === d.cramped).length}/${paired.length}`);
  }
  out.push('');
  // Bins: CRAMPED rate per bin of each variable.
  const binsOf = (label: string, value: (r: CrossRender) => number | null, edges: readonly number[]) => {
    const rows: (string | number)[][] = [];
    for (let i = 0; i + 1 < edges.length; i++) {
      const lo = edges[i]!, hi = edges[i + 1]!;
      const inBin = main.filter((r) => { const v = value(r); return v !== null && v >= lo && v < hi; });
      if (!inBin.length) continue;
      rows.push([label, `[${lo === -Infinity ? '-inf' : lo}, ${hi === Infinity ? 'inf' : hi})`, inBin.length, inBin.filter((r) => r.cramped).length, f(inBin.filter((r) => r.cramped).length / inBin.length, 2),
        f(inBin.reduce((n, r) => n + r.placement, 0) / inBin.length, 2)]);
    }
    return rows;
  };
  out.push('### CRAMPED rate per bin', '');
  out.push(table(['variable', 'bin', 'renders', 'CRAMPED', 'rate', 'placement mean'], [
    ...binsOf('walkwayWidthM', (r) => r.quality.walkwayWidthM, [0, 0.6, 0.7, 0.8, 0.9, Infinity]),
    ...binsOf('useZoneIntrusions', (r) => r.quality.useZoneIntrusions, [0, 1, 2, 3, Infinity]),
    ...binsOf('densityRatio', (r) => r.quality.densityRatio, [0, 0.2, 0.3, 0.4, 0.5, 0.6, Infinity]),
    ...binsOf('densityRatio - cap', (r) => r.quality.densityRatio - r.cap, [-Infinity, -0.4, -0.3, -0.2, -0.1, 0, Infinity]),
    ...binsOf('pre-solve estimate', (r) => r.estimate, [0, 0.2, 0.3, 0.4, 0.5, 0.6, Infinity]),
  ]), '');
  // Precision / recall per threshold, pooled and per arm group for the trigger forms.
  out.push('### Precision / recall per threshold (pooled renders)', '');
  const rows: (string | number)[][] = [];
  for (const fam of PROXY_FAMILIES) {
    for (const t of fam.thresholds) {
      const p = proxyOf(fam.family, t);
      const c = confusion(main, p);
      rows.push([fam.family, p.name, c.tp, c.fp, c.fn, c.tn, f(c.precision), f(c.recall), f(c.specificity), f(c.balancedAccuracy)]);
    }
  }
  out.push(table(['family', 'proxy', 'TP', 'FP', 'FN', 'TN', 'precision', 'recall', 'specificity', 'balanced accuracy'], rows), '');
  out.push('### Trigger forms per arm group', '');
  out.push(table(['proxy', ...groups], REGISTRATION_CANDIDATES.map((p) => [p.name, ...groups.map((g) => {
    const c = confusion(main.filter((r) => `${r.round}/${r.arm}` === g), p);
    return `BA ${f(c.balancedAccuracy)} (P ${f(c.precision, 2)}, R ${f(c.recall, 2)})`;
  })])), '');
  // E10a2 review finding 6: a rebuilt render that is not the judged text means the scored scene is not the tagged one.
  const registration: CrossTab['registration'] = mismatched.length
    ? { proxy: null, balancedAccuracy: null, rule: `refused: ${mismatched.length} rebuilt renders differ from the judged text (${mismatched.map((r) => `${r.round}/${r.id}`).join(', ')})` }
    : registerProxy(main);
  out.push(`registered proxy: ${registration.proxy ?? 'NONE'} (balanced accuracy ${f(registration.balancedAccuracy)}; ${registration.rule})`, '');
  return { registration, report: `${out.join('\n')}\n` };
}
