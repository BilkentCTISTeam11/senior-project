/**
 * CV3-03 §9.2 guard (03d): a WALL item's wall is read through the one resolver (`itemWallSegment`, web `itemWallOf`),
 * because a kitchen-run member may hang on an interior-wall face, which has no `wallIndex`. This test fails on any NEW
 * `walls[item.wallIndex]`-style read of an item's wall in the engine, the web editor or the API. The allow-list names
 * each remaining line with the reason it never sees a run member (or does not need its wall).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = join(__dirname, '../../..');
const ROOTS = ['packages/scene-engine/src', 'apps/web/src', 'apps/api/src'];
/**
 * An index access with an item's `wallIndex`: `[item.wallIndex]`, `[p.item?.wallIndex!]`, `[member.wallIndex]`, …
 * (03d review n2: optional chaining and more receiver names). A tripwire, not a proof: an index first copied into a
 * local (`const at = item.wallIndex; walls[at]`) is not seen, so reviews still check new wall lookups.
 */
const READ = /\[\s*(?:[\w$]+\??\.)*(?:item|i|guest|host|placed|it|member|entry|sel|selected|target|m|p)!?\??\.wallIndex!?\s*\]/g;

/** [file, trimmed line, why it is not a run member's wall, occurrences (default 1)]. */
const ALLOWED: [string, string, string, number?][] = [
  ['packages/scene-engine/src/runs/walls.ts', 'return item.wallIndex === undefined ? null : (walls[item.wallIndex] ?? null);', 'the resolver itself (free WALL items)'],
  ['packages/scene-engine/src/geometry.ts', 'const wall = item.wallIndex === undefined ? undefined : wallsOf(polygon)[item.wallIndex];', 'placedItemRotationY returns a run member’s own rotation before this line'],
  ['packages/scene-engine/src/mountRules.ts', 'const wall = item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];', 'pinnedHeight: curtains and spots; run members are skipped by pinFixedItems (M2)'],
  ['packages/scene-engine/src/lighting.ts', 'item.wallIndex === undefined ? undefined : wallsOf(input.room.floorPolygon)[item.wallIndex];', 'light fixtures (never run members)'],
  ['packages/scene-engine/src/wallReproject.ts', 'const oldWall = item.wallIndex === undefined ? undefined : oldWalls[item.wallIndex];', 'reprojectWallItems skips run-owned items (M2)'],
  ['packages/scene-engine/src/wallReproject.ts', 'const sameWall = sameCount && oldWall !== undefined && newWalls[item.wallIndex!] !== undefined;', 'reprojectWallItems skips run-owned items (M2)'],
  ['packages/scene-engine/src/wallReproject.ts', 'wall = newWalls[item.wallIndex!]!;', 'reprojectWallItems skips run-owned items (M2)'],
  ['packages/scene-engine/src/wallReproject.ts', 'const current = item.wallIndex === undefined ? undefined : walls[item.wallIndex];', 'repairDetachedWallItems skips run-owned items (M2)'],
  ['apps/web/src/editor/editor.store.ts', 'const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];', 'hangCurtains, curtainsOnRail (57-D) and railCurtainsOf (CV2-21c): curtains only', 3],
  ['apps/web/src/editor/curtainLayerRender.ts', 'const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];', 'the render plan of curtains on a layered rail (CV2-21b): curtains only'],
  ['apps/web/src/editor/editor.store.ts', 'const wall = item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];', 'curtainsOnRailOf (57-D) and railIdOfCurtain (z8tj1jaqrq): curtains only', 2],
  ['apps/web/src/editor/three/PlacedItemMesh.tsx', '() => (curtain && floorPolygon && item.wallIndex !== undefined ? wallsOf(floorPolygon)[item.wallIndex] : undefined),', 'the fade floor of a curtain on a korniş (z8tj1jaqrq): curtains only'],
  ['apps/web/src/editor/editor.store.ts', 'const wall = item.wallIndex !== undefined ? walls[item.wallIndex] : undefined;', 'findDuplicatePlacement (58-A): duplicateItem refuses run members and slot guests (main c2d8d123 merge)'],
  ['apps/web/src/editor/editor.store.ts', 'item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];', 'standOnFloor: mount switch, locked for run members (§8.5)'],
  ['apps/web/src/editor/editor.store.ts', "item.anchor === 'WALL' && item.wallIndex !== undefined ? walls[item.wallIndex] : undefined;", 'replace/swap re-fit, locked for run members (§8.5)'],
  ['apps/web/src/editor/three/shellFade.ts', "if (item.anchor === 'WALL' && item.wallIndex !== undefined) return fade.walls[item.wallIndex] ?? 1;", 'the fade of free wall items; run members use fadeWall before it (D10)'],
  ['apps/web/src/editor/three/PlacedItemMesh.tsx', 'const current = item.wallIndex === undefined ? undefined : walls[item.wallIndex];', 'wall drag, never started for a locked run member (§8.5, 03c m1)'],
  ['apps/web/src/editor/three/PlacedItemMesh.tsx', ') ?? (item.wallIndex === undefined ? undefined : walls[item.wallIndex]);', 'wall drag, never started for a locked run member (§8.5, 03c m1)'],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const wall = wallsOf(input.room.floorPolygon)[entry.wallIndex];", "AI-29: entry is the generator's TV-wall record (a room wall index), not a placed item"],
  ["apps/web/src/editor/ai/mergeProposal.ts", "const wall = walls2d[item.wallIndex!];", "an AI-placed curtain on a room wall; the AI never places run members"],
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') && !/[tT]est[kK]it\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

function found(): string[] {
  const hits: string[] = [];
  for (const root of ROOTS)
    for (const path of sources(join(REPO, root))) {
      const file = relative(REPO, path).split('\\').join('/');
      for (const raw of readFileSync(path, 'utf8').split('\n')) for (const _ of raw.matchAll(READ)) hits.push(`${file} | ${raw.trim()}`);
    }
  return hits.sort();
}

describe('CV3-03d item wall guard', () => {
  it('reads an item’s wall only through the resolver, outside the reviewed lines', () => {
    const allowed = ALLOWED.flatMap(([file, line, , n = 1]) => Array.from({ length: n }, () => `${file} | ${line}`)).sort();
    expect(found()).toEqual(allowed);
  });

  it('recognises the read forms', () => {
    const hits = (line: string) => [...line.matchAll(READ)].length;
    expect(hits('walls[item.wallIndex]')).toBe(1);
    expect(hits('walls[p.item.wallIndex]')).toBe(1);
    expect(hits('newWalls[item.wallIndex!]')).toBe(1);
    expect(hits('walls[item?.wallIndex]')).toBe(1);
    expect(hits('walls[member.wallIndex]')).toBe(1);
    expect(hits('walls[o.wallIndex]')).toBe(0); // an opening, not an item
  });
});
