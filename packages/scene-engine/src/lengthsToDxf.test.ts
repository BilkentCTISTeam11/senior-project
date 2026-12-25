import type { Vec2 } from '@keyif/scene-schema';
import { expect, it } from 'vitest';
import type { DollhouseInput } from './homeDollhouse';
import { parseLength } from './length';
import { homePlanDrawing } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { LEVELS, space } from './roomStairTestKit';
import { cornerFrom } from './wallDraft';

/** PRO-V2-14 A1: a length typed in millimetres is the length in the exported DXF. Read from the text of the file, not from the drawing. */
function roomSides(dxf: string): number[][] {
  const lines = dxf.split('\n');
  const rooms: Vec2[][] = [];
  let layer = '', kind = '';
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const [code, value] = [lines[i]!.trim(), lines[i + 1]!];
    if (code === '0') { kind = value; layer = ''; }
    if (kind !== 'LWPOLYLINE') continue;
    if (code === '8') { layer = value; if (layer === 'A-SPACE-E-') rooms.push([]); }
    if (layer === 'A-SPACE-E-' && code === '10') rooms.at(-1)!.push([Number(value), Number(lines[i + 3])]);
  }
  return rooms.map((p) => p.map(([x, y], i) => { const [nx, ny] = p[(i + 1) % p.length]!; return Math.hypot(nx - x, ny - y); }));
}
const typed = (text: string) => { const r = parseLength(text, 'mm'); if (!r.ok) throw new Error(text); return r.metres; };
/** Four typed walls, as the drawing makes them. */
function drawn(width: string, depth: string): Vec2[] {
  const a: Vec2 = [0, 0];
  const b = cornerFrom(a, typed(width), 0)!, c = cornerFrom(b, typed(depth), 270)!, d = cornerFrom(c, typed(width), 180)!;
  return [a, b, c, d];
}
const home = (rooms: Vec2[][], place: (i: number) => object): DollhouseInput =>
  ({ levels: [LEVELS[0]!], spaces: rooms.map((floorPolygon, i) => space(`r${i}`, 'L0', { ...place(i), room: { name: `Oda ${i}`, floorPolygon } })), connections: [] }) as unknown as DollhouseInput;

it('every whole millimetre from 100 to 30,000 comes out of the DXF as typed', () => {
  // Ten rooms in a home, and two lengths in a room: one along x and the next along z.
  const read = new Set<number>();
  let worst = 0;
  for (let from = 100; from <= 30_000; from += 20) {
    const pairs = Array.from({ length: 10 }, (_, i) => [from + 2 * i, from + 2 * i + 1] as const).filter(([mm]) => mm <= 30_000);
    const sides = roomSides(planDrawingToDxf(homePlanDrawing(home(pairs.map(([w, d]) => drawn(String(w), String(d))), (i) => ({ z: i * 31 })), 'L0', {})));
    expect(sides).toHaveLength(pairs.length);
    // Rooms keep their order in the file.
    sides.forEach((side, i) => [...pairs[i]!, ...pairs[i]!].forEach((mm, k) => {
      read.add(mm);
      worst = Math.max(worst, Math.abs(side[k]! - mm));
    }));
  }
  expect([Math.min(...read), read.has(30_000), read.size]).toEqual([100, true, 29_902]);
  expect(worst).toBeLessThan(0.005);
}, 120_000);

it('also for a room at a decimal place, turned by 0.3 rad', () => {
  for (const mm of [100, 999, 3850, 3857, 29_999]) {
    const [sides] = roomSides(planDrawingToDxf(homePlanDrawing(home([drawn(String(mm), '2400')], () => ({ x: 1.23456, z: -0.98765, rotationY: 0.3 })), 'L0', {})));
    for (const [k, length] of [mm, 2400, mm, 2400].entries()) expect(Math.abs(sides![k]! - length)).toBeLessThan(0.005);
  }
});
