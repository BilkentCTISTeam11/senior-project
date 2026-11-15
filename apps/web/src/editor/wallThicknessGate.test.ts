import { describe, expect, it, vi } from 'vitest';
import { shellWallThicknesses, wallThicknessEnabled } from './wallThicknessGate';

describe('LV-8k wall thickness gate', () => {
  it('the env flag is off unless "1"', () => {
    expect(wallThicknessEnabled()).toBe(false);
    expect(wallThicknessEnabled('')).toBe(false);
    expect(wallThicknessEnabled('0')).toBe(false);
    expect(wallThicknessEnabled('true')).toBe(false);
    expect(wallThicknessEnabled('1')).toBe(true);
    vi.stubEnv('VITE_WALL_THICKNESS', '1');
    expect(wallThicknessEnabled()).toBe(true);
    vi.unstubAllEnvs();
    expect(wallThicknessEnabled()).toBe(false);
  });

  it('the shell array is absent while no wall stores a thickness, else one value per edge', () => {
    const poly: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
    expect(shellWallThicknesses({ floorPolygon: poly })).toBeUndefined();
    expect(shellWallThicknesses({ floorPolygon: poly, walls: [{ }, { }, { }, { }] })).toBeUndefined();
    expect(shellWallThicknesses({ floorPolygon: poly, walls: [{ }, { thickness: 0.25 }, { }, { }] })).toEqual([0.1, 0.25, 0.1, 0.1]);
    expect(shellWallThicknesses({ floorPolygon: poly, walls: [{ thickness: 0.8 }, { }, { }, { }] })).toBeUndefined();
  });
});
