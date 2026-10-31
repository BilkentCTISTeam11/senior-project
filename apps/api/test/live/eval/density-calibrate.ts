import { layoutQuality, solveLayout, type LayoutInput } from '@keyif/scene-engine';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { densityCapFor } from '../../../src/ai/propose/density';
import { quantile } from './aggregate';
import { deserialiseLayoutInput, loadCorpus, type CorpusEntry } from './layout-capture';
import { briefEssentials } from './layout-replay';
import { crampedCrossTab, JUDGE_HISTORY_DIR } from './cramped-crosstab';
import { BriefIndex, frozenBriefIndex, simulateDensity, type SlotMeta } from './density-sim';
import { runDir } from './out-dir';
import { readCells } from './spend';

/**
 * AI-07 E9e calibration of the density cap (spec 5 E9e.2, review R10), $0 and offline:
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/density-calibrate.ts --core e9c0-ta,e9c0-tb,e9c0-v --hard e9c0-hs [--out <dir>]
 *     [--cap <value>] [--solve] [--judge <replay judge dir>] [--judge-history [<dir>]] [--judge-inbox e9=<dir>,e9e=<dir>]
 *
 * Prints the pre-solve density estimate (`layoutDensityEstimate`, what the pipeline compares with the cap) per room type for the
 * core and hard cells, the share of core cells above a range of caps, and, for the caps in `DENSITY_CAPS` (or one `--cap` for
 * every room type), what the drop does: cells affected, instances dropped and their categories, must-haves and brief essentials
 * among them (must be 0), and with `--solve` the working-tree solve before and after the drop (placed, `densityRatio`,
 * `walkwayWidthM`) of every affected cell. The simulation is `density-sim.ts`.
 *
 * AI-07 E10a2: the brief cache is read through the committed frozen index (`brief-index.manifest.json`, spec 4.3.1).
 * `--judge-history` (spec 4.3.6) adds the CRAMPED proxy cross-tab over the committed judge history (`cramped-crosstab.ts`;
 * default `judge-history/`, rounds `e9` and `e9e`) on the `--hard` corpus (`e9c0-hs`); `--judge-inbox` names the original judge
 * inboxes (outside the repo) to check that every rebuilt render is the text the judge saw.
 */

interface Row {
  entry: CorpusEntry;
  set: 'core' | 'hard';
  input: LayoutInput;
  meta: SlotMeta;
  before: number;
}

const f = (n: number | null | undefined, d = 3): string => (n === null || n === undefined || Number.isNaN(n) ? '-' : n.toFixed(d));
const table = (head: string[], rows: (string | number)[][]): string =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

export function calibrate(
  core: readonly string[], hard: readonly string[],
  options: { cap?: number; solve?: boolean; judge?: string; judgeHistory?: string; judgeInbox?: Record<string, string>; briefs?: BriefIndex } = {},
): string {
  const frozen = options.briefs ? null : frozenBriefIndex();
  const index = options.briefs ?? frozen!.index;
  const essentials = briefEssentials();
  const rows: Row[] = [];
  const cellsOf = (runs: readonly string[]) => runs.reduce((n, r) => n + readCells(join(runDir(r), 'cells.jsonl')).length, 0);
  for (const [set, runs] of [['core', core], ['hard', hard]] as const) {
    if (!runs.length) continue;
    const corpus = loadCorpus(runs.map((runId) => ({ runId, dir: runDir(runId) })));
    for (const entry of corpus.entries) {
      const input = deserialiseLayoutInput(entry.capture.input);
      const meta = index.metaOf(entry.capture);
      const before = simulateDensity(entry.capture, input, meta, Infinity).drop.before;
      rows.push({ entry, set, input, meta, before });
    }
  }
  const out: string[] = ['# AI-07 E9e density cap calibration', ''];
  const coreRows = rows.filter((r) => r.set === 'core');
  const coreCells = cellsOf(core);
  out.push(`core: ${coreCells} cells, ${coreRows.length} with a capture; hard: ${rows.length - coreRows.length} captures`);
  const matches = (set: Row['set']) => {
    const s = rows.filter((r) => r.set === set);
    return `${set} brief match exact ${s.filter((r) => r.meta.match === 'exact').length} / ambiguous ${s.filter((r) => r.meta.match === 'ambiguous').length} / none ${s.filter((r) => r.meta.match === 'none').length}`;
  };
  out.push(matches('core'), matches('hard'));
  if (frozen) out.push(`frozen brief index: ${frozen.files} files, list sha256 ${frozen.manifestSha256}`);
  out.push('');
  if (options.judgeHistory) {
    out.push(crampedCrossTab(hard, index, { historyDir: options.judgeHistory, ...(options.judgeInbox ? { inboxes: options.judgeInbox } : {}) }).report);
  }

  out.push('## Pre-solve density estimate per room type', '');
  const types = [...new Set(rows.map((r) => r.meta.roomType ?? '-'))].sort();
  const dist = (list: readonly number[]) => [list.length, f(quantile(list, 0.5)), f(quantile(list, 0.9)), f(quantile(list, 0.95)), f(quantile(list, 0.98)), f(list.length ? Math.max(...list) : NaN)];
  out.push(table(['room type', 'set', 'n', 'p50', 'p90', 'p95', 'p98', 'max'], types.flatMap((t) => (['core', 'hard'] as const).flatMap((set) => {
    const v = rows.filter((r) => r.set === set && (r.meta.roomType ?? '-') === t).map((r) => r.before);
    return v.length ? [[t, set, ...dist(v)]] : [];
  }))), '');

  out.push('## Core cells above a single cap (share of all core cells / of captured core cells)', '');
  const grid = [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.9, 1.0];
  out.push(table(['cap', 'core above', '% of cells', '% of captured', 'hard above'], grid.map((cap) => {
    const n = coreRows.filter((r) => r.before > cap).length;
    return [cap, n, f((100 * n) / coreCells, 2), f((100 * n) / coreRows.length, 2), rows.filter((r) => r.set === 'hard' && r.before > cap).length];
  })), '');

  // Review finding 4: the estimate against the judge's CRAMPED tags (a replay judge dir: key.json + outbox/*.json), per arm.
  if (options.judge && existsSync(join(options.judge, 'key.json'))) {
    const key = JSON.parse(readFileSync(join(options.judge, 'key.json'), 'utf8')) as { opaque: Record<string, { kind: string; run: string; cellKey: string; duplicate: boolean }>; arms: Record<string, string> };
    const scores = readdirSync(join(options.judge, 'outbox')).filter((f) => f.endsWith('.json')).sort()
      .flatMap((f) => (JSON.parse(readFileSync(join(options.judge!, 'outbox', f), 'utf8')) as { scores: { id: string; issues: string[]; placementSense: number }[] }).scores);
    const estimate = new Map(rows.map((r) => [r.entry.capture.cellKey, r.before]));
    const bins = [0, 0.3, 0.45, 0.6, 0.65, Infinity];
    const tab: (string | number)[][] = [];
    for (const arm of Object.keys(key.arms).sort()) {
      const judged = scores.flatMap((x) => {
        const k = key.opaque[x.id];
        const e = k && k.kind === 'cell' && !k.duplicate && k.run === arm ? estimate.get(k.cellKey) : undefined;
        return e === undefined ? [] : [{ e, cramped: x.issues.includes('CRAMPED'), placement: x.placementSense }];
      });
      for (let b = 0; b + 1 < bins.length; b++) {
        const inBin = judged.filter((j) => j.e >= bins[b]! && j.e < bins[b + 1]!);
        if (!inBin.length) continue;
        tab.push([`${arm} (${key.arms[arm]})`, `${bins[b]}-${bins[b + 1] === Infinity ? '' : bins[b + 1]}`, inBin.length, inBin.filter((j) => j.cramped).length,
          f(inBin.filter((j) => j.cramped).length / inBin.length, 2), f(inBin.reduce((n, j) => n + j.placement, 0) / inBin.length, 2)]);
      }
    }
    out.push('## Pre-solve estimate against the judge (CRAMPED tags, placementSense)', '');
    out.push(table(['arm', 'estimate', 'renders', 'CRAMPED', 'CRAMPED rate', 'placement mean'], tab), '');
  }

  // The caps under test: the pipeline's table, or one value for every room type.
  const capOf = (r: Row) => options.cap ?? densityCapFor(r.meta.roomType);
  out.push(`## Drop with ${options.cap !== undefined ? `cap ${options.cap} for every room type` : 'DENSITY_CAPS'}`, '');
  const affected: { row: Row; sim: ReturnType<typeof simulateDensity> }[] = [];
  for (const r of rows) {
    const sim = simulateDensity(r.entry.capture, r.input, r.meta, capOf(r));
    if (sim.drop.dropped.length) affected.push({ row: r, sim });
  }
  const perType = types.map((t) => {
    const of = (set: Row['set']) => affected.filter((a) => a.row.set === set && (a.row.meta.roomType ?? '-') === t);
    const n = (set: Row['set']) => rows.filter((r) => r.set === set && (r.meta.roomType ?? '-') === t).length;
    const cap = options.cap ?? densityCapFor(t === '-' ? null : (t as SlotMeta['roomType']));
    return [t, cap, `${of('core').length}/${n('core')}`, of('core').reduce((s, a) => s + a.sim.drop.dropped.length, 0), `${of('hard').length}/${n('hard')}`, of('hard').reduce((s, a) => s + a.sim.drop.dropped.length, 0)];
  });
  out.push(table(['room type', 'cap', 'core cells affected', 'core items dropped', 'hard cells affected', 'hard items dropped'], perType), '');
  const coreAffected = affected.filter((a) => a.row.set === 'core').length;
  out.push(`core cells affected ${coreAffected} of ${coreCells} (${f((100 * coreAffected) / coreCells, 2)}% of cells, ${f((100 * coreAffected) / coreRows.length, 2)}% of captured); gate <= 2%`);
  const essentialDrops = affected.flatMap((a) => {
    const ess = new Set(essentials.get(a.row.entry.capture.briefId) ?? []);
    const left = new Set(a.sim.input.requests.map((x) => a.sim.input.products.get(x.productId)?.categorySlug));
    return a.sim.categories.filter((c) => ess.has(c) && !left.has(c)).map((c) => `${a.row.entry.capture.briefId}|${a.row.entry.capture.templateKey}|${a.row.entry.capture.repeat}: ${c}`);
  });
  out.push(`must-have instances dropped: ${affected.reduce((n, a) => n + a.sim.mustHaveDropped, 0)}; brief essentials dropped entirely: ${essentialDrops.length}${essentialDrops.length ? ` (${essentialDrops.join('; ')})` : ''}`);
  out.push(`relation references removed: ${affected.reduce((n, a) => n + a.sim.strippedRefs, 0)}; requests re-anchored: ${affected.reduce((n, a) => n + a.sim.reanchored, 0)}; surface guests removed with their dropped host (simulation only): ${affected.reduce((n, a) => n + a.sim.orphanGuests.length, 0)}`, '');
  if (affected.length) {
    const solved = affected.map((a) => {
      if (!options.solve) return { a, q: null };
      const full = solveLayout(a.row.input);
      const cut = solveLayout(a.sim.input);
      return { a, q: { full, cut, qf: layoutQuality(a.row.input, full), qc: layoutQuality(a.sim.input, cut) } };
    });
    out.push(table(
      ['set', 'cell', 'brief|room|rep', 'room type', 'match', 'estimate before -> after', 'dropped', ...(options.solve ? ['placed full -> cut', 'densityRatio full -> cut', 'walkway full -> cut'] : [])],
      solved.map(({ a, q }) => [
        a.row.set, a.row.entry.capture.cellKey.slice(0, 12), `${a.row.entry.capture.briefId}|${a.row.entry.capture.templateKey}|${a.row.entry.capture.repeat}`,
        a.row.meta.roomType ?? '-', a.row.meta.match, `${f(a.sim.drop.before)} -> ${f(a.sim.drop.after)}`, a.sim.categories.join(', '),
        ...(q ? [`${q.full.placed.length} -> ${q.cut.placed.length}`, `${f(q.qf.densityRatio)} -> ${f(q.qc.densityRatio)}`, `${q.qf.walkwayWidthM} -> ${q.qc.walkwayWidthM}`] : []),
      ]),
    ), '');
  }
  return `${out.join('\n')}\n`;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const args = process.argv.slice(2);
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const list = (name: string) => (value(name) ?? '').split(',').filter(Boolean);
  const cap = value('--cap');
  const judge = value('--judge');
  // `--judge-history` takes an optional directory (default: the committed `judge-history/`).
  const historyArg = value('--judge-history');
  const judgeHistory = args.includes('--judge-history') ? resolve(historyArg && !historyArg.startsWith('--') ? historyArg : JUDGE_HISTORY_DIR) : undefined;
  const judgeInbox = value('--judge-inbox')
    ? Object.fromEntries(value('--judge-inbox')!.split(',').map((kv) => kv.split('=') as [string, string]).map(([k, v]) => [k, resolve(v)]))
    : undefined;
  const report = calibrate(list('--core'), list('--hard'), {
    ...(cap ? { cap: Number(cap) } : {}), solve: args.includes('--solve'), ...(judge ? { judge: resolve(judge) } : {}),
    ...(judgeHistory ? { judgeHistory } : {}), ...(judgeInbox ? { judgeInbox } : {}),
  });
  process.stdout.write(report);
  const out = value('--out');
  if (out) {
    mkdirSync(resolve(out), { recursive: true });
    writeFileSync(join(resolve(out), 'calibration.md'), report);
  }
}
