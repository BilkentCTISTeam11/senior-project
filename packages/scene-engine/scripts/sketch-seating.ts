/** Offline, deterministic sketch. Use the existing API-package tsx installation (no dependency install):
 * cd apps/api && node --import tsx ../../packages/scene-engine/scripts/sketch-seating.ts
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import { aabbOf, doorSwingPolygon, footprintCorners, placedItemRotationY, polygonDistance } from '../src/geometry';
import { wallsOf } from '../src/polygon';
import { footprintOf, type ProductDims } from '../src/validation';
import { seatingArchetypes, type SeatingCandidate } from '../src/layout/seatingArchetypes';
import type { LayoutInput } from '../src/layout/types';

const fixture = JSON.parse(await readFile(new URL('../src/layout/__fixtures__/ai-rearrange-living.json', import.meta.url), 'utf8'));
const scene = SceneDocumentSchema.parse(fixture.scene);
const input: LayoutInput = {
  room: RoomDocumentSchema.parse(fixture.room), scene,
  products: new Map((fixture.products as ProductDims[]).map((p) => [p.productId, p])),
  fixtures: new Map(),
  requests: scene.items.map((item) => ({ itemId: item.id, productId: item.productId, variantId: item.variantId, assetVersion: item.assetVersion, anchor: item.anchor })),
  relations: { items: scene.items.map((item) => ({ item: item.id, ...(item.parentItemId ? { onSurface: item.parentItemId } : {}) })) },
  allowMoveManual: true,
};
const started = performance.now();
const candidates = seatingArchetypes(input).slice(0, 5);
const elapsedMs = performance.now() - started;
if (candidates.length < 5) throw new Error(`Expected five admissible candidates, received ${candidates.length}`);

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const points = (polygon: Vec2[]) => polygon.map((p) => p.join(',')).join(' ');
const fmt = (n: number) => Number(n.toFixed(3));
const walls = wallsOf(input.room.floorPolygon);
const box = aabbOf(input.room.floorPolygon);
const seatCategories = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk']);
const degrees = (item: PlacedItem) => fmt(((placedItemRotationY(item, input.room.floorPolygon) * 180 / Math.PI) % 360 + 360) % 360);

function sketch(candidate: SeatingCandidate, index: number): string {
  const id = `arrow-${index}`;
  const items = [...candidate.items].sort((a, b) => Number(input.products.get(b.productId)?.categorySlug === 'hali') - Number(input.products.get(a.productId)?.categorySlug === 'hali'));
  const furniture = items.map((item) => {
    const dims = input.products.get(item.productId)!;
    const category = dims.categorySlug ?? 'unknown';
    const rug = category === 'hali', seat = seatCategories.has(category);
    const angle = placedItemRotationY(item, input.room.floorPolygon);
    const x = item.position.x, z = item.position.z;
    const fill = rug ? '#d3a66b' : seat ? '#63836b' : category === 'sehpa' ? '#b98152' : '#6c8497';
    const arrowLength = Math.min(0.36, dims.depth * 0.4);
    const front: Vec2 = [Math.sin(angle), Math.cos(angle)];
    // Labels remain upright even when the SKU footprint is rotated.
    const labelZ = rug ? z + Math.min(dims.width, dims.depth) / 2 - 0.08 : category === 'tv-unitesi' ? z + 0.13 : z - 0.065;
    return `<g><title>${escape(item.id)} · ${escape(category)} · ${dims.width} × ${dims.depth} m · ${degrees(item)}°</title>
      <polygon points="${points(footprintCorners(footprintOf(item, dims, input.room.floorPolygon)))}" fill="${fill}" fill-opacity="${rug ? 0.26 : item.anchor === 'SURFACE' ? 0.35 : 0.9}" stroke="${fill}" stroke-width="0.018" ${rug ? 'stroke-dasharray="0.06 0.04"' : ''}/>
      <text x="${x}" y="${labelZ}" text-anchor="middle" font-size="0.095" fill="#15251e">${escape(category)}</text>
      ${item.parentItemId ? '' : `<text x="${x}" y="${labelZ + 0.12}" text-anchor="middle" font-size="0.085" fill="#15251e">${escape(item.id)}</text>`}
      ${seat ? `<line x1="${x + front[0] * 0.12}" y1="${z + front[1] * 0.12}" x2="${x + front[0] * arrowLength}" y2="${z + front[1] * arrowLength}" stroke="#193e2b" stroke-width="0.023" marker-end="url(#${id})"/>` : ''}</g>`;
  }).join('\n');
  const openings = input.room.openings.map((opening) => {
    const wall = walls[opening.wallIndex]!;
    const point = (offset: number): Vec2 => [wall.start[0] + wall.dir[0] * offset, wall.start[1] + wall.dir[1] * offset];
    const a = point(opening.offset), b = point(opening.offset + opening.width);
    const line = (colour: string, width: number) => `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${colour}" stroke-width="${width}"/>`;
    if (opening.type === 'WINDOW') return `${line('#faf8f3', 0.12)}${line('#4bafc6', 0.055)}`;
    const swing = doorSwingPolygon(input.room.floorPolygon, opening, 24);
    return `${line('#faf8f3', 0.13)}${swing ? `<polygon points="${points(swing)}" fill="#f3b54b" fill-opacity="0.18" stroke="#c28b30" stroke-width="0.018" stroke-dasharray="0.05 0.035"/>` : ''}${line('#c28b30', 0.025)}`;
  }).join('\n');
  const normal = walls[candidate.wallIndex]!.inwardNormal;
  const axisEnd: Vec2 = [candidate.focal[0] + normal[0] * 6, candidate.focal[1] + normal[1] * 6];
  return `<article><h2>${index + 1}. ${escape(candidate.archetype)}</h2><p>Score ${candidate.score.toFixed(3)} · path ≥ ${candidate.walkwayWidthM.toFixed(2)} m · wall ${candidate.wallIndex}</p>
    <svg role="img" aria-label="Candidate ${index + 1}, ${escape(candidate.archetype)}, top-down seating plan" viewBox="${box.minX - 0.25} ${box.minZ - 0.25} ${box.maxX - box.minX + 0.5} ${box.maxZ - box.minZ + 0.5}">
      <defs><marker id="${id}" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0,0 L5,2.5 L0,5" fill="#193e2b"/></marker>
      <clipPath id="room-${index}"><polygon points="${points(input.room.floorPolygon)}"/></clipPath></defs>
      <polygon points="${points(input.room.floorPolygon)}" fill="#faf8f3" stroke="#393b37" stroke-width="0.075"/>
      <line x1="${candidate.focal[0]}" y1="${candidate.focal[1]}" x2="${axisEnd[0]}" y2="${axisEnd[1]}" stroke="#b6b1a7" stroke-dasharray="0.07 0.07" stroke-width="0.012" clip-path="url(#room-${index})"/>
      ${openings}${furniture}
    </svg></article>`;
}
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI-27b seating sketches</title>
<style>body{margin:0;padding:28px;font:15px system-ui,sans-serif;color:#25372c;background:#eeeee8}h1{margin:0 0 8px;font-size:26px}header{max-width:1000px;margin-bottom:24px}p{color:#5c655d;margin:6px 0 14px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:20px}article{background:white;border:1px solid #d5d9d1;border-radius:16px;padding:20px}h2{margin:0;font-size:19px}svg{display:block;width:100%;max-height:620px}footer{margin-top:24px;color:#5c655d}</style>
<header><h1>Seating archetypes · top 5</h1><p>Actual fixture SKUs · 4.8 × 5.6 m · no resizing · deterministic offline generation (${elapsedMs.toFixed(1)} ms)</p><p>Green: seats and facing arrows · amber sector: door swing · blue: window · translucent tan: rug · dashed line: focal axis. Coordinates are metres; +Z points down.</p></header>
<main class="grid">${candidates.map(sketch).join('\n')}</main><footer>Source: src/layout/__fixtures__/ai-rearrange-living.json. Lower scores are better. Hover a footprint for SKU dimensions.</footer></html>`;
const output = new URL('../../../out/sketch/seating.html', import.meta.url);
await mkdir(new URL('.', output), { recursive: true });
await writeFile(output, html);
console.log(JSON.stringify({ output: fileURLToPath(output), candidates: candidates.length, elapsedMs: fmt(elapsedMs), best: {
  archetype: candidates[0]!.archetype, score: fmt(candidates[0]!.score), wallIndex: candidates[0]!.wallIndex, walkwayWidthM: candidates[0]!.walkwayWidthM,
  coffeeGapsM: Object.fromEntries(candidates[0]!.items.filter((item) => seatCategories.has(input.products.get(item.productId)!.categorySlug ?? '')).map((seat) => {
    const coffee = candidates[0]!.items.find((item) => item.id === 'coffee')!;
    const shape = (item: PlacedItem) => footprintCorners(footprintOf(item, input.products.get(item.productId)!, input.room.floorPolygon));
    return [seat.id, fmt(polygonDistance(shape(seat), shape(coffee)))];
  })),
  poses: candidates[0]!.items.map((item) => ({ id: item.id, category: input.products.get(item.productId)!.categorySlug, x: fmt(item.position.x), y: fmt(item.position.y), z: fmt(item.position.z), degrees: degrees(item) })),
} }, null, 2));
