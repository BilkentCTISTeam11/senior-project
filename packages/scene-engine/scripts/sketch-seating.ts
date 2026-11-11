/** Offline sketch using the recorded F0 bench inputs; run from apps/api with node --import tsx. */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { diverseCandidates, evaluateSeatingLayout, seatingArchetypesWithReasons, seatingFamilyContains, type SeatingCandidate } from '../src/layout/seatingArchetypes';
import { deserialiseLayoutInput } from '../../../apps/api/src/ai/propose/layout-capture-serialise';
import { svg } from '../../../apps/api/test/placement-bench/render';
import type { BenchResult } from '../../../apps/api/test/placement-bench/run';
const root = new URL('../../../', import.meta.url);
const baseline = JSON.parse(await readFile(new URL('out/placement-bench/f0-baseline-20261110/results.json', root), 'utf8')) as { results: BenchResult[] };
const ids = ['a-owner', 'a-wide', 'a-narrow', 'a-balcony', 'a-partly-furnished', 'a-capture-1', 'a-huge (synthetic)'];
const escape = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
const COST_ORDER = ['facing', 'deadFloor', 'tvDistance', 'tvAngle', 'tvGap', 'coffee', 'axis', 'balance', 'rug', 'placement', 'focalWall', 'formation', 'doorBack', 'window', 'path'];
const f = (n: number | undefined) => n === undefined ? '-' : n.toFixed(2);
const table = (costs: Record<string, number>, metrics: Record<string, number> | undefined) =>
  `<table><tr><th>term</th><th>points</th></tr>${COST_ORDER.map(k => `<tr class="${(costs[k] ?? 0) > 0.005 ? 'hit' : ''}"><td>${k}</td><td>${f(costs[k])}</td></tr>`).join('')}</table>` +
  `<p class="m">${Object.entries(metrics ?? {}).map(([k, v]) => `${k.replace(/M$|Deg$/, '')} ${f(v)}${k.endsWith('Deg') ? '°' : k.endsWith('M') ? ' m' : ''}`).join(' · ')}</p>`;
const sections: string[] = [], summary: unknown[] = [];
for (const id of ids) {
  const synthetic = id.startsWith('a-huge');
  const row = baseline.results.find(r => r.id === (synthetic ? 'a-wide' : id));
  if (!row?.trace.solverInput) { summary.push({ id, error: 'missing baseline input' }); continue; }
  const input = deserialiseLayoutInput(row.trace.solverInput);
  let shown = row;
  if (synthetic) {
    // The a-wide inventory in a 13 x 9 m hall: one group must not stretch to fill it.
    input.room = { ...input.room, floorPolygon: [[0, 0], [13, 0], [13, 9], [0, 9]], openings: input.room.openings.filter(o => o.wallIndex < 2) };
    shown = { ...row, id, room: input.room } as BenchResult;
  }
  const started = performance.now();
  const { candidates, reasons, rejected, proposals } = seatingArchetypesWithReasons(input);
  const ms = Math.round(performance.now() - started);
  const sceneOf = (c: SeatingCandidate) => ({ ...input.scene, items: [...input.scene.items.filter(item => !input.requests.some(r => r.itemId === item.id)), ...c.items] });
  const shownTop = diverseCandidates(candidates, 3);
  const panels = shownTop.map((candidate, i) => `<article class="${candidate.moved ? 'moved' : ''}"><h3>#${i + 1} ${candidate.archetype} — ${candidate.score.toFixed(2)} pts${candidate.moved ? ' — TV WALL MOVED' : ''}</h3>${svg(shown, sceneOf(candidate), `${id}-${i}`)}
    <p class="m">TV wall ${candidate.wallIndex}${candidate.moved ? ' (moved from its current wall)' : ' (current wall)'} · path ${candidate.walkwayWidthM} m · movement tie ${f(candidate.movementTie)}</p>${table(candidate.costs, candidate.metrics)}</article>`);
  let ownerSummary: unknown = null;
  const owner = row.reference?.scene;
  if (id === 'a-owner' && owner) {
    const feasible = { ...owner, items: owner.items.map(item => item.id === 'wing' ? { ...item, position: { ...item.position, x: item.position.x - 0.7 } } : item) };
    const moving = feasible.items.filter(item => input.requests.some(r => r.itemId === item.id));
    const inFamily = seatingFamilyContains(input, moving);
    const wide = seatingArchetypesWithReasons(input, { limit: 150 }).candidates;
    const evaluation = evaluateSeatingLayout(input, moving, {}, wide);
    ownerSummary = { inFamily, rank: evaluation?.rank ?? null, of: evaluation?.distinctCandidates, score: evaluation?.score, valid: evaluation?.valid, costs: evaluation?.costs };
    panels.push(`<article class="owner"><h3>Owner variant (wing 0.7 m off the window wall) — ${f(evaluation?.score)} pts</h3>${svg(shown, feasible, `${id}-owner`)}
      <p class="m">in candidate family: <b>${inFamily ? 'yes' : 'NO'}</b> · valid: ${evaluation?.valid} · rank within the current-wall family of ${evaluation?.distinctCandidates} distinct candidates: <b>${evaluation?.rank ?? `worse than all ${evaluation?.distinctCandidates}`}</b> (best ${f(candidates[0]?.score)}, #${wide.length} ${f(wide[wide.length - 1]?.score)}) · path ${f(evaluation?.walkwayWidthM)} m</p>${evaluation ? table(evaluation.costs, evaluation.metrics) : ''}</article>`);
  }
  const reasonText = reasons.length ? reasons.map(r => `<b class="reason">${r}</b>`).join(' ') : 'none';
  sections.push(`<h2>${id}</h2><p>Reason codes: ${reasonText} · ${candidates.length} distinct candidates, ${proposals} geometrically plausible proposals, ${ms} ms · rejected: ${escape(JSON.stringify(rejected))}</p>
    ${reasons.includes('NEEDS_SECOND_ZONE') ? `<p class="zone">NEEDS_SECOND_ZONE: ${f(candidates[0]?.metrics?.unusedWidthM)} m of free width and ${f(candidates[0]?.metrics?.unusedDepthM)} m of free depth stay unused beside/behind the best single group (threshold 4.5 m = one 3.6 m conversation diameter + 0.9 m path). A second seating zone is needed; the group is not stretched.</p>` : ''}
    <section>${panels.join('') || '<p>No candidate: see the reason codes and rejection counts above.</p>'}</section>`);
  summary.push({ id, reasons, count: candidates.length, ms, archetype: candidates[0]?.archetype ?? null, wall: candidates[0]?.wallIndex, cost: candidates[0]?.score ?? null,
    top3: shownTop.map(c => `${c.archetype}@w${c.wallIndex}${c.moved ? ' MOVED' : ''} ${c.score.toFixed(2)}`), rejected, owner: ownerSummary });
}
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Seating generator sketches</title><style>body{font:14px system-ui;background:#efefe9;margin:2em;max-width:1500px}section{display:flex;flex-wrap:wrap;gap:1em}article{flex:1 1 320px;background:white;padding:1em;min-width:0;max-width:480px}article.owner{outline:3px solid #bd7e27}article.moved{outline:3px solid #a8272e}svg{width:100%;height:340px}table{border-collapse:collapse;font-size:12px}td,th{padding:1px 8px;text-align:left}tr.hit{background:#fdf0d5;font-weight:600}.m{font-size:12px;color:#444}.reason{color:#a8272e}.zone{background:#fff3cd;padding:8px}</style>
<h1>Seating generator — step 1b sketch sheet</h1>
<p>Offline F0 bench inputs. Lower cost is better; every term is in points (1 = mild defect, 5+ = serious). Highlighted rows are non-zero. Arrows show seat facing; the TV unit stands on the TV wall.</p>
<p><b>Terms (units):</b> facing = seat-to-seat conversation distance (facing pairs front-to-front ideal 2.1-3.0 m, soft to 3.6 m; group diameter &lt;= 3.6 m) · deadFloor = free width beside the group beyond 1.5 m (0.5 pt per m, cap 2) · tvDistance = main seat to TV, ideal 1.5-2.5 x diagonal (diagonal = TV width / 0.87) · tvAngle = best seat beyond 10 deg, the intended viewing seat beyond 15 deg (heavy beyond 45), backs to the TV · tvGap = path between TV unit and table under 0.6 m · coffee = seat-to-table gap, ideal 0.35-0.5 m, soft to 0.9 m when facing seats are more than 3 m apart · axis = table off the TV axis · balance = weight centroid off the axis · rug = uncovered front legs / table off rug / oversize · placement = float-vs-wall (sofa 0.2-0.9 m off a wall) · focalWall = TV on a window/door wall · formation = taste nudge for the far seat · doorBack = seat back to the entrance within 1.5 m or door-swing touched · window = item in the window opening zone (sofa up to sill + 5 cm is nearly free) · path = (0.9 m - walkway width) x 10. Keeping the TV wall is lexicographic, not a cost: other walls appear only when none is feasible on the current wall (red outline, TV_WALL_MOVED). The top 3 skip near-duplicates (same archetype and wall, cost within 0.3, items within 0.5 m or group centre moved under 0.5 m). Metrics lines are metres or degrees.</p>
${sections.join('')}</html>`;
const output = new URL('out/sketch/seating.html', root);
await mkdir(new URL('.', output), { recursive: true });
await writeFile(output, html);
console.log(JSON.stringify({ output: fileURLToPath(output), scenes: summary }, null, 2));
