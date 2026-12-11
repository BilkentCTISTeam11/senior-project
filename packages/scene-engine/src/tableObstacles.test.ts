import { describe, expect, it } from 'vitest';
import { createTableZoneRaster, tableObstacleZones, type LocalRect } from './tableObstacles';

type P = [number, number, number];
/** The 12 triangles of a box given as its eight corners: bottom ring then top ring, same order. */
const prism = (bottom: P[], top: P[]): number[] => {
  const quads: P[][] = [bottom, top];
  for (let i = 0; i < 4; i++) quads.push([bottom[i]!, bottom[(i + 1) % 4]!, top[(i + 1) % 4]!, top[i]!]);
  return quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!].flat());
};
const ring = (x0: number, z0: number, x1: number, z1: number, y: number): P[] => [
  [x0, y, z0],
  [x1, y, z0],
  [x1, y, z1],
  [x0, y, z1],
];
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
  prism(ring(x0, z0, x1, z1, y0), ring(x0, z0, x1, z1, y1));

/** Whether something 8 cm square standing at (x, z) would hit a zone (a thick part's zones outline it, faces only). */
const covers = (zones: LocalRect[], x: number, z: number) =>
  zones.some((r) => x + 0.04 > r.minX && x - 0.04 < r.maxX && z + 0.04 > r.minZ && z - 0.04 < r.maxZ);

const top = box(-0.8, 0.72, -0.45, 0.8, 0.76, 0.45);
const legs = [-1, 1].flatMap((sx) => [-1, 1].flatMap((sz) => box(sx * 0.7 - 0.03, 0, sz * 0.35 - 0.03, sx * 0.7 + 0.03, 0.72, sz * 0.35 + 0.03)));

describe('tableObstacleZones', () => {
  it('finds four legs and ignores the top and the space between them', () => {
    const zones = tableObstacleZones([...top, ...legs]);
    for (const x of [-0.7, 0.7]) for (const z of [-0.35, 0.35]) expect(covers(zones, x, z)).toBe(true);
    expect(covers(zones, 0, 0)).toBe(false);
    expect(covers(zones, 0, 0.35)).toBe(false);
    expect(covers(zones, 0.7, 0)).toBe(false);
  });

  it('finds a single central pedestal only', () => {
    const zones = tableObstacleZones([...top, ...box(-0.06, 0, -0.06, 0.06, 0.72, 0.06)]);
    expect(covers(zones, 0.03, 0.03)).toBe(true);
    for (const r of zones) expect(Math.max(-r.minX, r.maxX, -r.minZ, r.maxZ)).toBeLessThan(0.11);
  });

  it('follows a splayed base: a thin plate under a column and slanted legs only where they are low', () => {
    const plate = box(-0.3, 0, -0.3, 0.3, 0.02, 0.3);
    expect(covers(tableObstacleZones([...top, ...plate]), 0.25, 0.25)).toBe(true);
    // A leg running from x = 0.6 on the floor to x = 0 at 0.72 m: above 0.45 m (x < 0.22) it is out of the chair's reach.
    const splayed = prism(ring(0.58, -0.02, 0.62, 0.02, 0), ring(-0.02, -0.02, 0.02, 0.02, 0.72));
    const zones = tableObstacleZones(splayed);
    expect(covers(zones, 0.59, 0.001)).toBe(true);
    expect(covers(zones, 0.3, 0.001)).toBe(true);
    expect(covers(zones, 0.1, 0.001)).toBe(false);
  });

  it('keeps a low stretcher between the legs', () => {
    const zones = tableObstacleZones([...top, ...legs, ...box(-0.7, 0.1, -0.02, 0.7, 0.14, 0.02)]);
    expect(covers(zones, 0.3, 0.001)).toBe(true);
    expect(covers(zones, 0.3, 0.2)).toBe(false);
  });

  it('skips flat floor decals and everything above the band', () => {
    expect(tableObstacleZones([...top, ...box(-0.5, 0, -0.3, 0.5, 0.001, 0.3)])).toEqual([]);
  });
});

describe('table zones by seat', () => {
  it('measures the bands from the lowest point of the model', () => {
    // The same table modelled around its centre: floor at y = -0.38, so the top is still 72 cm up.
    const centred = [...top, ...legs].map((v, i) => (i % 3 === 1 ? v - 0.38 : v));
    const zones = tableObstacleZones(centred);
    expect(covers(zones, 0.7, 0.35)).toBe(true);
    expect(covers(zones, 0, 0)).toBe(false);
    // And one modelled above the origin keeps its legs inside the band.
    expect(covers(tableObstacleZones([...top, ...legs].map((v, i) => (i % 3 === 1 ? v + 0.5 : v))), -0.7, -0.35)).toBe(true);
  });

  it('reaches a footrest at 60 cm with a bar stool only', () => {
    const table = [...top, ...legs, ...box(-0.7, 0.58, -0.02, 0.7, 0.62, 0.02)];
    expect(covers(tableObstacleZones(table, 'sandalye'), 0.3, 0.001)).toBe(false);
    expect(covers(tableObstacleZones(table, 'tabure'), 0.3, 0.001)).toBe(false);
    expect(covers(tableObstacleZones(table, 'bar-taburesi'), 0.3, 0.001)).toBe(true);
  });

  it('streams triangles from one reused buffer', () => {
    const soup = [...top, ...legs];
    const raster = createTableZoneRaster(0);
    const buffer = new Float64Array(9);
    for (let t = 0; t < soup.length; t += 9) {
      buffer.set(soup.slice(t, t + 9));
      raster.add(buffer);
    }
    expect(raster.zones().sandalye).toEqual(tableObstacleZones(soup));
  });
});
