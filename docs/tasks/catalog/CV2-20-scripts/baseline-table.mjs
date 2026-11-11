// CV2-20 P0: prints the markdown tables of docs/tasks/catalog/CV2-20-baseline.md from the JSON the e2e probe wrote
// (docs/tasks/catalog/CV2-20-baseline-data/<project>-<room>.json). Run: node baseline-table.mjs   (plain node, no dependencies)
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../CV2-20-baseline-data/', import.meta.url));
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort();
// Lp = the spec's luma proxy: sRGB encoding of the linear-light luminance of the displayed pixel (scripts/default-spot.mjs `grey`).
const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const enc = (x) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const proxy = (p) => Math.round(enc(0.2126 * lin(p.r) + 0.7152 * lin(p.g) + 0.0722 * lin(p.b)));
const fmt = (p) =>
  p ? `${Math.round(p.r)},${Math.round(p.g)},${Math.round(p.b)} (Lp ${proxy(p)})` : 'n/a';
const short = (id) => id.replace(/^.*-ds/, 'ds');

for (const file of files) {
  const d = JSON.parse(readFileSync(dir + file, 'utf8'));
  const inv = d.inventory;
  console.log(`\n### ${d.project} / ${d.room}  (${file})\n`);
  console.log(
    `tier ${inv.tier}; room ${d.bounds.width} x ${d.bounds.depth} m, ceiling ${d.roomDoc.ceilingHeight} m, ${d.roomDoc.floorPolygon.length} walls; ` +
      `default spots ${inv.spotCount}: lit ${inv.litIds.length} (${inv.resolvedLights.length} lights, ${inv.mergedIds.length} spots in merged lights), glow-only ${inv.glowOnlyIds.length}.`,
  );
  console.log(
    `\nResolved lights: ${inv.resolvedLights.map((l) => `slot ${l.slot} ${l.members ? `merge[${l.members.map(short).join('+')}]` : short(l.itemId)} I=${l.intensity} cone=${l.angleDeg}° shadow=${l.castShadow}`).join('; ')}`,
  );
  console.log(
    `\nFinishes (store): floor ${d.finishes.floor.key}, default wall ${d.finishes.defaultWall.key}`,
  );
  console.log(`\nGlow-only ids: ${inv.glowOnlyIds.map(short).join(', ') || 'none'}`);
  console.log(
    `\nFloor camera: ${JSON.stringify(d.floorCamera)}; grid points pulled inward: ${d.floorGridMovedInward.join(', ') || 'none'}`,
  );
  console.log(
    '\n| floor point | at (x,z) | night R,G,B (luma) | night R/B | day R,G,B (luma) | day R/B |\n|---|---|---|---|---|---|',
  );
  const names = Object.keys(d.scene.night.floor);
  for (const n of names) {
    const a = d.scene.night.floor[n];
    const b = d.scene.day.floor[n];
    const at = d.floorPoints.find((f) => f.name === n).at;
    console.log(
      `| ${n} | ${at[0]}, ${at[2]} | ${fmt(a)} | ${a ? a.rb : 'n/a'} | ${fmt(b)} | ${b ? b.rb : 'n/a'} |`,
    );
  }
  const grid = names.filter((n) => /^F-[NMS][WCE]$/.test(n));
  for (const mode of ['night', 'day']) {
    const l = grid
      .map((n) => d.scene[mode].floor[n])
      .filter(Boolean)
      .map(proxy);
    const avg = l.reduce((s, v) => s + v, 0) / l.length;
    console.log(
      `\n${mode} floor grid (${l.length} points): min ${Math.min(...l)}, avg ${avg.toFixed(1)}, min/avg uniformity ${(Math.min(...l) / avg).toFixed(3)}`,
    );
  }
  console.log(
    '\n| wall | nearest lit light (xz m) | nearest spot item (xz m) | mode | 0.6 m | 1.2 m | 2.0 m |\n|---|---|---|---|---|---|---|',
  );
  for (const w of d.walls)
    for (const mode of ['night', 'day']) {
      const r = d.scene[mode].walls[w.wall];
      console.log(
        `| ${w.wall} (${w.lengthM} m, point at ${w.pointAlongEdgeM} m) | ${w.nearestLitLightXZ} | ${w.nearestSpotItemXZ} | ${mode} | ${fmt(r['h0.6'])} | ${fmt(r['h1.2'])} | ${fmt(r['h2'])} |`,
      );
    }
  const ref = d.neutralReference6500K?.night.floor;
  if (ref)
    console.log(
      `\nNeutral reference (all default spots 6500 K ${d.neutralReference6500K.lightColorHex}, night): under-spot ${fmt(ref['F-underSpot'])} R/B ${ref['F-underSpot']?.rb}; under-light ${fmt(ref['F-underLight'])} R/B ${ref['F-underLight']?.rb}; grid R/B ${grid.map((n) => ref[n]?.rb).join(' ')}`,
    );
  const c = d.ceilingPoint;
  console.log(
    `\nCeiling point ${JSON.stringify(c.at)} (${c.distToNearestSpotItem} m from the nearest spot): night ${fmt(d.scene.night.ceiling['C-point'])}, day ${fmt(d.scene.day.ceiling['C-point'])}`,
  );
  const sc = d.scene.night.sceneInventory;
  console.log(
    `\nBase lights (night): ${sc.lights
      .filter((l) => !/Spot|Point/.test(l.type))
      .map((l) => `${l.type} ${l.intensity} ${l.color}`)
      .join(
        '; ',
      )}; tone mapping ${sc.toneMapping}, exposure ${sc.exposure}; materials: ${sc.materials.map((m) => `${m.mesh}${m.material ? '/' + m.material : ''} ${m.color} r${m.roughness}${m.map ? ' map' : ''}`).join('; ')}`,
  );
  const dc = d.scene.day.sceneInventory;
  console.log(
    `Base lights (day): ${dc.lights
      .filter((l) => !/Spot|Point/.test(l.type))
      .map((l) => `${l.type} ${l.intensity} ${l.color}`)
      .join('; ')}`,
  );
}
