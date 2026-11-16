import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeDollhouseRooms, homeDollhouseStairs } from './homeDollhouse';
import { homeStairs } from './homeStairs';
import evim from './__fixtures__/evimStairHome.json';

/**
 * Regression (owner E23c): `stairRailings` read `process.env.NOM`, which throws a ReferenceError in the browser (no `process`). Every stair with a
 * wall handrail (explicit Sol / Sağ / İki taraf, or the auto wall) lost ALL railings (posts, newels, plan lines, stairwell guard) there, while
 * Node-only runs never failed. These tests run the engine with `process` removed, like a browser bundle.
 */
const CONN = evim.connections[0]!;
const home = (wallHandrail: string | undefined) => {
  const railings: Record<string, unknown> = {
    inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' },
    outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' },
    edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' },
  };
  if (wallHandrail !== undefined) railings.wallHandrail = wallHandrail;
  return { ...evim, connections: [{ ...CONN, params: { ...CONN.params, railings } }] } as never;
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('railings in a browser (no `process`)', () => {
  it.each(['NONE', 'LEFT', 'RIGHT', 'BOTH', undefined])('wallHandrail %s keeps the outer posts, the newels, the plan line and the stairwell guard', (wh) => {
    vi.stubGlobal('process', undefined);
    expect(typeof process).toBe('undefined');
    const input = home(wh);
    const s = homeStairs(input)[0]!;
    expect(s.railings).not.toBeNull();
    expect(s.railings!.paths.filter((p) => p.kind === 'outer').length).toBeGreaterThan(0);
    expect(s.railings!.newels.length).toBeGreaterThan(0);
    expect(s.railings!.planLines.lower.length).toBeGreaterThan(0);
    expect(s.railings!.paths.some((p) => p.kind === 'guard')).toBe(true);
    const d = homeDollhouseStairs(input, homeDollhouseRooms(input), { separateWallHandrails: true }).stairs[0]!;
    expect(d.meshUpper?.positions.length ?? 0).toBeGreaterThan(0);
    if (wh === 'LEFT' || wh === 'RIGHT' || wh === 'BOTH') expect(s.railings!.paths.some((p) => p.kind === 'wall')).toBe(true);
  });
});
