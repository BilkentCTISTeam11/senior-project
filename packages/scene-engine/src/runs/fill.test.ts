/** CV3-05a §4.4 — `fillSegment`: the hand-checked fill vector table, the residues and the order of choice. */
import { describe, expect, it } from 'vitest';
import { fillReachable, fillSegment } from './fill';

const fmt = (lambda: number, forced = 0, optional = false) => {
  const r = fillSegment(lambda, { forced, optional });
  const forcedF = r.fillers.slice(0, r.forcedCount).map((f) => `+F${f}`);
  const optF = r.fillers.slice(r.forcedCount).map((f) => `(F${f})`);
  return [...r.modules.map(String), ...forcedF, ...optF].join(' ') || 'nothing';
};

describe('CV3-05a §4.4 fillSegment vectors', () => {
  it.each<[number, number, boolean, string]>([
    [3.0, 0, false, '60 60 60 60 60'],
    [2.5, 0, false, '90 80 80'],
    [2.1, 0, false, '90 60 60'],
    [1.65, 0, false, '60 60 45'],
    [0.77, 0, false, '45 30'],
    [0.35, 0, false, '30'],
    [0.25, 0, false, 'nothing'],
    [0.12, 0, false, 'nothing'],
    [2.43, 0, true, '60 60 60 60 (F3)'],
    [1.2, 0, true, '60 60'],
    [3.0, 1, false, '90 80 60 60 +F10'],
    [2.45, 1, false, '60 60 60 60 +F5'],
    [2.4, 1, false, '90 80 60 +F10'],
    [1.8, 1, false, '90 80 +F10'],
    [1.5, 1, false, '80 60 +F10'],
    [0.82, 1, false, '45 30 +F7'],
    [0.77, 1, false, '40 30 +F7'],
    [0.65, 1, false, '60 +F5'],
    [0.4, 1, false, '30 +F10'],
    [0.33, 1, false, '30 +F3'],
    [3.47, 1, false, '80 80 60 60 60 +F7'],
    [4.13, 1, false, '90 80 60 60 60 60 +F3'],
    [2.104, 1, false, '80 60 60 +F10'],
    [3.0, 2, false, '90 80 60 60 +F5 +F5'],
    [2.4, 2, false, '90 80 60 +F5 +F5'],
  ])('Λ %s, forced %s, optional %s → %s', (lambda, forced, optional, expected) => {
    expect(fmt(lambda, forced, optional)).toBe(expected);
  });

  it('residues: an open end keeps up to 4 cm (N 76–79 without a filler), a forced filler leaves under 1 cm', () => {
    expect(fillSegment(0.77).rest).toBeCloseTo(0.02, 9);
    expect(fillSegment(0.35).rest).toBeCloseTo(0.05, 9);
    for (const cm of [76, 77, 78, 79]) expect(fillSegment(cm / 100).rest).toBeLessThanOrEqual(0.04 + 1e-9);
    expect(fillSegment(2.104, { forced: 1 }).rest).toBeCloseTo(0.004, 9);
    for (let cm = 33; cm <= 600; cm++) expect(fillSegment(cm / 100 + 0.004, { forced: 1 }).rest, `${cm}`).toBeLessThan(0.01);
  });

  it('no lone filler (R3b): below 30 cm nothing is placed, at any forced count', () => {
    for (const forced of [0, 1, 2]) for (let cm = 0; cm < 30; cm++) expect(fillSegment(cm / 100, { forced, optional: true }).modules).toEqual([]);
    expect(fillSegment(0.2, { forced: 1 }).fillers).toEqual([]);
  });

  it('a forced filler is dropped only when no fill keeps it (30–32 cm at a wall)', () => {
    expect(fmt(0.31, 1)).toBe('30');
    expect(fmt(0.35, 2)).toBe('30 +F5');
  });

  it('the width set is intersected with the template standards', () => {
    expect(fmt(0.77)).toBe('45 30');
    expect(fillSegment(0.77, { standards: [40, 60, 80] }).modules).toEqual([60]);
    expect(fillReachable(70)).toBe(true);
    expect(fillReachable(35)).toBe(false);
    expect(fillReachable(0)).toBe(true);
    expect([0, 30, 40, 45, 50, 60, ...Array.from({ length: 60 }, (_, i) => 70 + 5 * i)].every((cm) => fillReachable(cm))).toBe(true);
    expect([10, 20, 35, 55, 65, 71].some((cm) => fillReachable(cm))).toBe(false);
  });
});
