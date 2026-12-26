/**
 * 66-E E2 guard (CV2-24 §5a.2, R10-F7): a guest's `position.y` is derived from a support's `.topY` only through `guestBaseY` (draped:
 * `topY - down`) or `recessGuestBase`; `restPlaneY` is the inverse. A line that assigns a `y` from a `.topY`, or reads the `.topY` of
 * a support result, anywhere else would put a draped guest back on the seat plane (its skirt sinking `down` into the mattress) without
 * failing to compile. The allow-list names each remaining line by its text, with the reason it assigns no guest base.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = join(__dirname, '../../..');
const ROOTS = ['packages/scene-engine/src', 'apps/web/src/editor', 'apps/web/src/rooms', 'apps/api/src'];
/** The `.topY` of a support-like result. */
const SUPPORT_TOP = /\b(?:support|supported|result|placement|spot|sup)\??\.topY\b/;
/** A `y` assigned (`y = `, `y: `) from any `.topY`. */
const Y_FROM_TOP = /\by\s*[:=](?!=)[^;]*\.topY\b/;
/** The sanctioned route: the `.topY` is an argument of `guestBaseY(` on the same line. */
const SANCTIONED = /\bguestBaseY\([^()]*\.topY\b/;

/** [file, trimmed line, why it assigns no guest base]. */
const ALLOWED: [string, string, string][] = [
  ['packages/scene-engine/src/validation.ts', "if (Math.abs(rest - support.topY) > tol) {", 'a comparison (E4 rest-plane equality), not an assignment'],
  ['packages/scene-engine/src/validation.ts', '} else if (Math.abs(y - support.topY) > tol &&', 'a comparison for the non-drape guests (flat products keep the old range check), not an assignment'],
  ['packages/scene-engine/src/recessPlacement.ts', 'const topY = support.topY;', 'the physical top of a recess root; the recessed guest base is `recessGuestBase(topY, depth)`'],
  ['apps/web/src/editor/editor.store.ts', '? { hostId: host.id, position: { x, y: placement.baseY, z }, rotationY: rotation, topY: placement.topY }', 'a recessed spot: y is `placement.baseY` (the recess base); `topY` is carried as a separate field for the ray plane'],
  ['apps/web/src/editor/editor.store.ts', 'if (!spots.some((spot) => spot.topY !== undefined)) return spots;', 'ray planes of recessed spots (C20): a plane height, not a guest position'],
  ['apps/web/src/editor/editor.store.ts', 'spot.topY === undefined ? spot : { ...spot, position: { ...spot.position, y: spot.topY } },', 'ray plane of a recessed spot (C20): the plane, never the guest base'],
  ['packages/scene-engine/src/wallUnfolding.ts', "shapes.push({ id: `joinery:${o.zoneId}`, layer: 'WALL', u: hull(ring.map((p) => p[0])), y: [o.baseY, o.topY], d: hull(ring.map((p) => p[1])), covers: true, clip: true });", 'the height range of a joinery outline on the wall unfolding (PRO-V2-13): drawn, no guest rests on it'],
];

function sources(dir: string): string[] {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' || entry.name === 'node_modules' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

const flagged = (line: string): boolean => !SANCTIONED.test(line) && (SUPPORT_TOP.test(line) || Y_FROM_TOP.test(line));

function found(): string[] {
  const hits: string[] = [];
  for (const root of ROOTS)
    for (const path of sources(join(REPO, root))) {
      const file = relative(REPO, path).split('\\').join('/');
      for (const raw of readFileSync(path, 'utf8').split('\n')) if (flagged(raw)) hits.push(`${file} | ${raw.trim()}`);
    }
  return hits.sort();
}

describe('66-E guest base-height guard', () => {
  it('assigns a guest y from a .topY only through guestBaseY / recessGuestBase', () => {
    expect(found()).toEqual(ALLOWED.map(([file, line]) => `${file} | ${line}`).sort());
  });

  it('recognises the assignment forms and the sanctioned route', () => {
    expect(flagged('y = support.topY;')).toBe(true);
    expect(flagged('position: { x, y: result.topY, z },')).toBe(true);
    expect(flagged('const seat = support.topY;')).toBe(true);
    expect(flagged('y = guestBaseY(support.topY, dims, probe);')).toBe(false);
    expect(flagged('const level = ground.topY - groundLevel;')).toBe(false);
  });
});
