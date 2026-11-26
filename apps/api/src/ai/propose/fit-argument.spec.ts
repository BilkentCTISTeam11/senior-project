import { describe, expect, it } from 'vitest';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { explainFit, explainNoSpace, fitArgument, fitRank } from './fit-argument';

const door = (over: Partial<RoomOpening> = {}): RoomOpening => ({ id: 'entry', type: 'DOOR', wallIndex: 0, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT', ...over }) as RoomOpening;
const box = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const bed = { id: 'bed', category: 'yatak', width: 1.72, depth: 2.14 };
const lamp = { id: 'lamp', category: 'lambader', width: 0.52, depth: 0.52 };
const stand = { id: 'n1', category: 'komodin', width: 0.5, depth: 0.4 };

describe('fitArgument (AI-29 3b)', () => {
  it('a bed that is larger than the room in both orientations is ROOM_TOO_SMALL, the lamp still fits (a-cannot-fit)', () => {
    const r = fitArgument({ polygon: box(1.5, 2), openings: [door()], obstacles: [], items: [bed, lamp] });
    expect(r.verdicts.find((v) => v.id === 'bed')).toMatchObject({ fits: false, code: 'ROOM_TOO_SMALL' });
    expect(r.verdicts.find((v) => v.id === 'lamp')).toMatchObject({ fits: true });
  });
  it('never declares the a-small-bedroom set unfit (bed + 2 nightstands in 2.9 x 3.8 m)', () => {
    const r = fitArgument({ polygon: box(2.9, 3.8), openings: [door({ offset: 0.3 })], obstacles: [], items: [bed, stand, { ...stand, id: 'n2' }] });
    expect(r.verdicts.every((v) => v.fits)).toBe(true);
  });
  it('a piece that fits the room only inside the door swing is WOULD_BLOCK_DOOR', () => {
    const r = fitArgument({ polygon: box(1, 1), openings: [door({ offset: 0.1, width: 0.8 })], obstacles: [], items: [{ id: 'w', category: 'gardirop', width: 0.9, depth: 0.9 }] });
    expect(r.verdicts[0]).toMatchObject({ fits: false, code: 'WOULD_BLOCK_DOOR' });
  });
  it('a fixed item that leaves only slivers is NO_CLEAR_WALL', () => {
    const r = fitArgument({ polygon: box(2, 1), openings: [], obstacles: [[[0.3, 0], [1.7, 0], [1.7, 1], [0.3, 1]]], items: [{ id: 'k', category: 'kitaplik', width: 0.6, depth: 0.4 }] });
    expect(r.verdicts[0]).toMatchObject({ fits: false, code: 'NO_CLEAR_WALL' });
  });
  it('total footprint above the free floor drops the least important item first (bed before lamp)', () => {
    // 2.1 x 2.1 m room (4.41 m2, no door): 3.2 + 0.72 + 0.81 m2 of footprints is 4.73 m2, so the lamp (least important) is left out.
    const items = [{ id: 'lamp', category: 'lambader', width: 0.9, depth: 0.9 }, { id: 'bed', category: 'yatak', width: 2.0, depth: 1.6 }, { id: 'w', category: 'gardirop', width: 1.2, depth: 0.6 }];
    const r = fitArgument({ polygon: box(2.1, 2.1), openings: [], obstacles: [], items });
    const by = Object.fromEntries(r.verdicts.map((v) => [v.id, v]));
    expect(by.bed!.fits).toBe(true);
    expect(by.w!.fits).toBe(true);
    expect(by.lamp!.fits).toBe(false);
    expect(by.lamp!.code).toBe('ROOM_TOO_SMALL');
    expect(by.lamp!.detail.byArea).toBe(true);
  });
  it('ranks a bed above a nightstand above a lamp', () => {
    expect(fitRank('yatak')).toBeGreaterThan(fitRank('komodin'));
    expect(fitRank('komodin')).toBeGreaterThan(fitRank('lambader'));
  });
  it('explains in Turkish and English with the sizes', () => {
    const v = fitArgument({ polygon: box(1.5, 2), openings: [door()], obstacles: [], items: [bed] }).verdicts[0]!;
    const e = explainFit('yatak', v);
    expect(e.code).toBe('ROOM_TOO_SMALL');
    expect(e.en).toContain('bed');
    expect(e.en).toContain('1.72 x 2.14 m');
    expect(e.tr).toContain('1,72 x 2,14 m');
    expect(e.tr).toContain('Yatak');
    expect(explainNoSpace('lambader').tr).toContain('lambader');
  });
});
