import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { captureSafe } from '../../src/ai/propose/proposal-trace';
import { catalogue, captureInput, heldoutRequested, loadScenes, REPO, type BenchScene } from './scenes';
import { benchDiff, type BenchDiff } from './diff';
import { readRatings } from './ratings';
import { runScene, type BenchResult } from './run';
import { renderSheet } from './render';
import { THRESHOLDS } from './metrics';

/** Mirrors test/live/guard.ts: reject CI, require explicit opt-in and a bounded budget.
 * F0 deliberately offers a live plan only; a paid executor is a separately approved later step.
 */
export function livePlan(env: NodeJS.ProcessEnv): { mode: string; maxUsd: number } {
  if (env.CI || env.RUN_AI_LIVE !== '1') throw new Error('Live guard: requires RUN_AI_LIVE=1 outside CI');
  const cap = Number(env.AI_LIVE_MAX_USD);
  if (!Number.isFinite(cap) || cap <= 0 || cap > 3) throw new Error('Live guard: AI_LIVE_MAX_USD must be > 0 and <= 3');
  return { mode: 'live-plan-only; no provider calls', maxUsd: cap };
}

/**
 * Imported capture products enter the shared bench catalogue. The world sorts candidates by price and keeps the cheapest 10 BEFORE a scene
 * filters its own products, so a cheap synthetic price let the captures (33 and growing, many sofas and rugs) crowd the bench scenes'
 * own products out of the list and slots went unplaced (NO_MATCH). A price above every bench product keeps them last. Capture scenes pin
 * or move their products, they never need to be found as candidates.
 */
const CAPTURE_PRICE = 100_000_000;

export function importCaptures(dir: string): { scenes: BenchScene[]; found: number; skipped: number; duplicates: number } {
  if (!existsSync(dir)) return { scenes: [], found: 0, skipped: 0, duplicates: 0 };
  const files: string[] = [];
  const scan = (path: string) => {
    for (const name of readdirSync(path).sort()) {
      const file = join(path, name);
      if (statSync(file).isDirectory()) scan(file);
      else if (name.endsWith('.json')) files.push(file);
    }
  };
  scan(dir);
  const scenes: BenchScene[] = [];
  let skipped = 0, duplicates = 0;
  const seen = new Set<string>();
  for (const file of files) {
    try {
      const record = JSON.parse(readFileSync(file, 'utf8'));
      const input = captureInput(record);
      const operation = /^[a-f0-9]{16}$/.test(record.operation ?? '') ? record.operation as string : null;
      const dedupKey = operation ?? createHash('sha256').update(JSON.stringify(captureSafe(record.input ?? record.data?.input))).digest('hex');
      if (seen.has(dedupKey)) { duplicates++; continue; }
      seen.add(dedupKey);
      const scriptedReplies: Record<string, unknown[]> = {};
      if (operation && existsSync(join(dir, `proposal-${operation}`))) {
        for (const stageFile of readdirSync(join(dir, `proposal-${operation}`)).sort().filter((f) => /^stage-\d+-(relations|layout-repair)\.json$/.test(f))) {
          const stage = JSON.parse(readFileSync(join(dir, `proposal-${operation}`, stageFile), 'utf8')).data;
          if (stage?.feature && stage.json) (scriptedReplies[stage.feature] ??= []).push(captureSafe({ json: stage.json }) as { json: unknown });
        }
        for (const feature of Object.keys(scriptedReplies)) scriptedReplies[feature] = scriptedReplies[feature]!.map((v) => (v as { json: unknown }).json);
      }
      const index = scenes.length + 1, prefix = `capture-${index}`;
      const productKeys = new Map<string, string>();
      for (const [id, p] of input.products) {
        const key = `${prefix}-product-${productKeys.size + 1}`;
        productKeys.set(id, key);
        catalogue[key] = { source: 'local-layout-capture; ids-only conversion', category: p.categorySlug ?? 'unknown', name: key, price: CAPTURE_PRICE, priceSynthetic: true,
          width: p.width, depth: p.depth, height: p.height, anchor: p.anchorType, allowed: p.allowedAnchors, carriesItems: p.carriesItems, fixtureType: (p.fixtureType ?? 'NONE') as NonNullable<import('../../src/ai/propose/__fixtures__/world').WorldProduct['fixtureType']> };
      }
      const requests = new Set(input.requests.map((r) => r.itemId));
      const existing = new Map(input.scene.items.map((i) => [i.id, i]));
      const items = input.requests.map((r, n) => {
        const old = existing.get(r.itemId);
        return { id: r.itemId, productKey: productKeys.get(r.productId)!, position: old?.position ?? { x: 1 + n * .3, y: 0, z: 1 }, rotationY: old?.rotationY ?? 0, ...(old?.parentItemId ? { parentItemId: old.parentItemId } : {}) };
      });
      if (!items.length || items.some((i) => !i.productKey)) throw new Error('Empty/incomplete capture');
      scenes.push({ id: `${input.allowMoveManual ? 'a' : 'c'}-${prefix}`, flow: input.allowMoveManual ? 'A' : 'B', roomType: items.some((i) => catalogue[i.productKey]!.category === 'yatak') ? 'BEDROOM' : 'LIVING', room: input.room,
        items, fixed: input.scene.items.filter((i) => !requests.has(i.id)).map((i) => ({ id: i.id, productKey: productKeys.get(i.productId)!, position: i.position, rotationY: i.rotationY })),
        // allowMoveManual false = a chat "place" card: replay it in its real mode (PLACE_ONLY, nothing moved, the products pinned in request
        // order) with the model's recorded relations, not as a FULL_ROOM design with the bench's own relations.
        ...(input.allowMoveManual ? {} : { placeOnly: true as const }),
        pins: input.allowMoveManual ? [] : items.map((i) => i.productKey), balconyOpeningIds: [], expectedReference: null,
        script: scriptedReplies.relations?.length ? 'recorded local relations (no live call)' : 'plausible-v1 (legacy flow inferred from allowMoveManual)',
        scriptedReplies: scriptedReplies.relations?.length ? scriptedReplies : undefined, expectedFailure: false });
    } catch { skipped++; }
  }
  return { scenes, found: files.length, skipped, duplicates };
}

const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
export function summarize(results: BenchResult[]) {
  const groups = (key: (r: BenchResult) => string) => Object.fromEntries([...new Set(results.map(key))].map((id) => {
    const rows = results.filter((r) => key(r) === id);
    return [id, { scenes: rows.length, completed: rows.filter((r) => r.completed).length, passed: rows.filter((r) => r.measurements.passed).length,
      placedRatio: mean(rows.map((r) => r.measurements.metrics.placedRatio)), pathM: mean(rows.map((r) => r.measurements.metrics.walkwayWidthM)) }];
  }));
  const comfort: Record<string, string[]> = {
    coffeeOutsideComfort: results.filter((r) => r.completed && r.measurements.metrics.coffeeAccess.some((p) => p.gapM < .35 || p.gapM > .5)).map((r) => r.id),
    noGoodFocalSeat: results.filter((r) => r.completed && r.measurements.metrics.seatTv.some((p) => !p.ok)).map((r) => r.id),
    nightstandRelation: results.filter((r) => r.completed && r.measurements.metrics.bedNightstand.some((p) => !p.ok)).map((r) => r.id),
    useZoneIntrusions: results.filter((r) => r.completed && r.measurements.metrics.quality.useZoneIntrusions > 0).map((r) => r.id),
    pathBelowComfort: results.filter((r) => r.completed && r.measurements.metrics.walkwayWidthM < .9).map((r) => r.id),
  };
  return { comfort, flow: groups((r) => r.flow), roomType: groups((r) => r.roomType), failures: Object.fromEntries([...new Set(results.flatMap((r) => [
    ...(r.failure ? [`PIPELINE_${r.failure}`] : []), ...Object.entries(r.measurements.mandatory).filter(([, ok]) => !ok).map(([k]) => k),
  ]))].map((key) => [key, results.filter((r) => r.failure && `PIPELINE_${r.failure}` === key || r.measurements.mandatory[key as keyof typeof r.measurements.mandatory] === false).map((r) => r.id)])) };
}
const isHeldout = (r: BenchResult) => (r as { heldout?: boolean }).heldout === true;
/** AI-31: held-out scenes are reported separately; the summaries and the baseline doc cover the tuning set only. */
export function splitHeldout(results: BenchResult[]) { return { tuning: results.filter((r) => !isHeldout(r)), heldout: results.filter(isHeldout) }; }
function markdown(runId: string, all: BenchResult[], meta: object): string {
  const { tuning: results, heldout } = splitHeldout(all);
  const summary = summarize(results);
  const groups = (rows: typeof summary.flow) => Object.entries(rows).map(([key, r]) => `| ${key} | ${r.scenes} | ${r.completed} | ${r.passed} | ${r.placedRatio.toFixed(3)} | ${r.pathM.toFixed(2)} |`).join('\n');
  const table = '| Group | Scenes | Completed | Mandatory pass | Mean placed | Mean path (m) |\n|---|---:|---:|---:|---:|---:|\n';
  return `# AI-28 F0 offline placement baseline\n\nRun: \`${runId}\`. Current branch only, real pipeline + scripted FakeAi; no live calls, DB access or placement changes.\n\n`+
    `## Flow\n\n${table}${groups(summary.flow)}\n\n## Room type\n\n${table}${groups(summary.roomType)}\n\n`+
    `## Scenes\n\n| Scene | Flow/type | Complete | Mandatory | Placed | Path m | Cohesion (best seat) | Unplaced reasons |\n|---|---|---|---|---:|---:|---:|---|\n`+
    results.map((r) => `| ${r.id} | ${r.flow}/${r.roomType} | ${r.completed ? 'yes' : r.failure} | ${r.measurements.passed ? 'PASS' : 'FAIL'} | ${r.measurements.metrics.placedRatio.toFixed(3)} | ${r.measurements.metrics.walkwayWidthM.toFixed(1)} | ${r.measurements.metrics.groupCohesionBestSeat?.toFixed(3) ?? 'n/a'} | ${[...new Set(r.unplaced.map((u) => u.reason))].join(', ') || 'none'} |`).join('\n')+
    `\n\n## Observed failure classes\n\n${Object.entries(summary.failures).map(([key, ids]) => `- ${key}: ${ids.join(', ')}`).join('\n') || '- None.'}\n\n`+
    `## Comfort failure classes (diagnostic)\n\n${Object.entries(summary.comfort).map(([key, ids]) => `- ${key} (${ids.length}): ${ids.join(', ') || 'none'}`).join('\n')}\n\n`+
    (heldout.length ? `\n## Held-out (reported separately, never used for tuning)\n\n${heldout.map((r) => `- ${r.id}: ${r.completed ? 'complete' : r.failure}, mandatory ${r.measurements.passed ? 'PASS' : 'FAIL'}, placed ${r.measurements.metrics.placedRatio.toFixed(3)}`).join('\n')}\n` : '')+
    `## Interpretation and limits\n\n- Hard: no new validator BLOCK, physical overlap/outside violations (including overlap warnings for measurement), 0.60 m opening and entry access, zero fixed movement, product/count preservation in A, attributed unplaced reasons. A missing item fails preservation even when safely unplaced.\n- Comfort only: 0.90 m path, 0.35–0.50 m coffee gap, 30°/1.5–3.5 m seat/focal relation, nightstand 0.15 m gap/0.30 m head alignment, use-zone intrusions >0.05 m². Full per-check details are in results.json and the sketch sheet.\n- Cohesion's focal predicate is measured using the best-facing seat; the production metric and solver are unchanged. Legacy quality is retained alongside it. Movement >0.5 m is a displacement proxy, not proof that a move was unnecessary.\n- The owner's reference is copied from golden.svg without repairing it. Its hard-check results appear separately; it is not assumed to satisfy today's window/spacing rules.\n- Catalogue dimensions/categories are copied from seed/catalog.json and the real golden fixture; no DB query. Golden/captured prices are synthetic because this is a placement benchmark with no budget. B uses one fixed SKU per category/count, matching A4's current contract.\n- Scripted answers are plausible diagnostic fixtures, not captured live-model answers. They are recorded per scene in trace.stages; an imported capture may instead carry recorded local relations. No human ratings have been supplied; the sheet exports ratings JSON. F1 is not approved by this baseline alone.\n- Free prose and image/credential/contact fields are redacted in traces. Geometric JSON, aliases and ids are retained. No request messages are persisted.\n- Local captures are deduplicated by operation hash (flat v1 file and proposal-folder layout are one sample). Recorded relation/repair answers are reused when available for rearrange. Legacy flow is inferred from allowMoveManual; full-flow provenance and missing stages are explicitly labelled synthetic.\n- The owner reverted the unmeasured placement patches in bbf9b44f before this task. This baseline measures the current branch directly from source; historical-patch A/B and paid-model baseline remain later work. --live is guarded, plan-only.\n\n## Reproduce\n\n\`pnpm --filter @keyif/api bench:placement --run-id ${runId}\`\n\nArtifacts: \`out/placement-bench/${runId}/results.json\`, \`index.html\`, \`fixtures.json\`. Nothing under out/ is committed.\n\nMetadata:\n\n\`\`\`json\n${JSON.stringify(meta, null, 2)}\n\`\`\`\n`;
}

/** Prints a bench diff; changed ids that the owner rated are marked, those are the layouts to re-rate. */
export function formatDiff(diff: BenchDiff, ratingsPath = resolve(REPO, 'docs/tasks/ai/AI-28-F0-ratings-owner.json')): string {
  const rated = existsSync(ratingsPath) ? readRatings(ratingsPath).ratings : {};
  const line = (id: string) => `  ${id}${rated[id] ? ` (owner: ${rated[id]})` : ''}${diff.details[id] ? ` - ${diff.details[id]!.slice(0, 3).join('; ')}${diff.details[id]!.length > 3 ? '; ...' : ''}` : ''}`;
  return [`Re-rate (final layout changed): ${diff.changed.length}`, ...diff.changed.map(line), `Unchanged: ${diff.unchanged.length}`,
    ...(diff.added.length ? [`New scenes (no previous run): ${diff.added.join(', ')}`] : []), ...(diff.removed.length ? [`Missing from the new run: ${diff.removed.join(', ')}`] : [])].join('\n');
}

/**
 * Flags: `--run-id <id>`, `--dry-run`, `--live` (plan only), `--heldout` (also run the held-out scenes; same as env BENCH_HELDOUT=1; reported separately),
 * `--diff <prev results.json> [--next <next results.json>]`: list scenes whose final layout changed (pose-level), so the owner re-rates
 * only those. With `--next` nothing runs; without it the run executes first and is diffed against its own results.json.
 */
export async function main(args = process.argv.slice(2)): Promise<void> {
  for (let i = 0; i < args.length; i++) {
    if (['--run-id', '--diff', '--next'].includes(args[i]!)) { if (!args[++i]) throw new Error('Missing value for placement-bench argument'); continue; }
    if (!['--dry-run', '--live', '--heldout'].includes(args[i]!)) throw new Error('Unknown placement-bench argument');
  }
  const value = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  if (value('--diff') && value('--next')) { process.stdout.write(`${formatDiff(benchDiff(value('--diff')!, value('--next')!))}\n`); return; }
  if (args.includes('--live')) {
    const plan = livePlan(process.env);
    if (!args.includes('--dry-run')) throw new Error('F0 live execution is deferred; only --live --dry-run is available');
    process.stdout.write(`${JSON.stringify(plan)}\n`); return;
  }
  const captures = importCaptures(join(process.env.RENODA_CAPTURES_DIR ?? join(homedir(), 'renoda-captures'), 'layout'));
  const scenes = [...loadScenes({ heldout: args.includes('--heldout') || heldoutRequested() }), ...captures.scenes];
  if (args.includes('--dry-run')) { process.stdout.write(`${scenes.length} offline scenes; A=${scenes.filter((s) => s.flow === 'A').length}, B=${scenes.filter((s) => s.flow === 'B').length}; captures=${captures.found}, skipped=${captures.skipped}\n`); return; }
  const runId = args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : `f0-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
  if (!runId || !/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('Invalid run id');
  const dir = resolve(REPO, 'out/placement-bench', runId);
  mkdirSync(dir, { recursive: true });
  const results: BenchResult[] = [];
  for (const scene of scenes) {
    const result = await runScene(scene);
    results.push(result);
    process.stdout.write(`${scene.id}${scene.heldout ? ' [held-out]' : ''}: ${result.measurements.passed ? 'PASS' : 'FAIL'} placed=${result.measurements.metrics.placedRatio.toFixed(2)} ${result.failure ?? ''}\n`);
  }
  const engineFile = require.resolve('@keyif/scene-engine');
  const meta = { runId, capturedAt: new Date().toISOString(), mode: 'offline-scripted', gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim(),
    engineResolution: engineFile.endsWith('.ts') ? 'current-source' : 'dist', solverSourceSha256: createHash('sha256').update(readFileSync(resolve(REPO, 'packages/scene-engine/src/layout/solve.ts'))).digest('hex'),
    engineSha256: createHash('sha256').update(readFileSync(engineFile)).digest('hex'),
    fixturesSha256: createHash('sha256').update(JSON.stringify(scenes)).digest('hex'),
    captures: { found: captures.found, imported: captures.scenes.length, skipped: captures.skipped, duplicates: captures.duplicates }, thresholds: THRESHOLDS };
  const split = splitHeldout(results);
  writeFileSync(join(dir, 'results.json'), JSON.stringify({ meta, summary: summarize(split.tuning), ...(split.heldout.length ? { heldout: { ids: split.heldout.map((r) => r.id), summary: summarize(split.heldout) } } : {}), results }, null, 2));
  writeFileSync(join(dir, 'fixtures.json'), JSON.stringify(captureSafe({ catalogue, scenes }), null, 2));
  writeFileSync(join(dir, 'index.html'), renderSheet(runId, results));
  writeFileSync(resolve(REPO, 'docs/tasks/ai/AI-28-F0-baseline.md'), markdown(runId, results, meta));
  process.stdout.write(`${JSON.stringify(summarize(split.tuning).flow)}\n${dir}\n`);
  if (split.heldout.length) process.stdout.write(`held-out: ${JSON.stringify(summarize(split.heldout).flow)}\n`);
  if (value('--diff')) process.stdout.write(`${formatDiff(benchDiff(value('--diff')!, join(dir, 'results.json')))}\n`);
}
if (require.main === module) main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : 'placement bench failed'}\n`); process.exitCode = 1; });
