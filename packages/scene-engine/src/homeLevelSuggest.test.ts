import { describe, expect, it } from 'vitest';
import { homeFloorClusters, homeLevelSuggest, type HomeLevelSuggestInput } from './homeLevelSuggest';
import evim from './__fixtures__/evimStairHome.json';

const lv = (id: string, sortOrder: number, elevation: number, name?: string) => ({ id, sortOrder, elevation, name });
const sp = (id: string, levelId: string, elevation = 0, extra: Record<string, unknown> = {}) => ({ id, levelId, elevation, placed: true, room: { name: id }, ...extra });
const stair = (id: string, a: string, b: string, riserCount = 15) => ({ id, kind: 'STAIR', spaceAId: a, spaceBId: b, params: { riserCount } });
const twoStoreys = (upper = 3.06): HomeLevelSuggestInput => ({
  levels: [lv('L0', 0, 0, 'Zemin kat'), lv('L1', 1, upper, 'Kat 2')],
  spaces: [sp('hall', 'L0'), sp('living', 'L0'), sp('landing', 'L1'), sp('bed', 'L1')],
  connections: [stair('s1', 'hall', 'landing')],
});
const item = (r: ReturnType<typeof homeLevelSuggest>, kind: string) => r.suggestions.filter((s) => s.kind === kind);

describe('homeLevelSuggest: two storeys joined by a 15-riser stair', () => {
  const input = { ...twoStoreys(), evidence: { stairs: [{ connectionId: 's1', countKind: 'counted' as const, riserCount: 15, totalRise: 2.785 }] } };
  const r = homeLevelSuggest(input);
  it('clusters two storeys', () => {
    expect(r.clusters.map((c) => [c.kind, c.storeyIndex])).toEqual([['STOREY', 0], ['STOREY', 1]]);
  });
  it('suggests 278 cm with HIGH confidence, never applied', () => {
    const [s] = item(r, 'LEVEL_HEIGHT');
    expect(s!.suggested).toBeCloseTo(2.79, 6); // whole cm, like the message
    expect(s!.change).toBeCloseTo(2.79 - 3.06, 6);
    expect(s!.id).toBe('level-height:L0:L1');
    expect(s!.confidence).toBe('HIGH');
    expect(s!.autoApply).toBe(false);
    expect(s!.preselect).toBe(false);
    expect(s!.message).toBe('Kat 2 yüksekliği 279 cm olarak düzeltilsin mi? (merdiven: 15 rıht) Şu an 306 cm.');
    expect(s!.shiftsLevelIds).toEqual(['L1']);
    expect(s!.affectedStairs![0]).toMatchObject({ connectionId: 's1', riserCount: 15 });
    expect(s!.affectedStairs![0]!.riseBefore).toBeCloseTo(3.06, 6);
    expect(s!.affectedStairs![0]!.riserHeightAfter).toBeCloseTo(2.79 / 15, 6);
  });
  it('does not mutate its input', () => {
    const copy = JSON.stringify(input);
    homeLevelSuggest(input);
    expect(JSON.stringify(input)).toBe(copy);
  });
  it('offers nothing when the model already matches', () => {
    const ok = homeLevelSuggest({ ...input, levels: [lv('L0', 0, 0), lv('L1', 1, 2.785)] });
    expect(item(ok, 'LEVEL_HEIGHT')).toEqual([]);
  });
  it('holds the spaces elevations when converting stair rise to a level difference', () => {
    const r2 = homeLevelSuggest({ ...input, spaces: [sp('hall', 'L0'), sp('landing', 'L1', -0.06)] });
    expect(item(r2, 'LEVEL_HEIGHT')[0]!.suggested).toBeCloseTo(2.85, 6);
  });
  it('a moved level shifts every level above and only stairs crossing the boundary change', () => {
    const three: HomeLevelSuggestInput = {
      levels: [lv('L0', 0, 0), lv('L1', 1, 3), lv('L2', 2, 6)],
      spaces: [sp('a', 'L0'), sp('b', 'L1'), sp('c', 'L1'), sp('d', 'L2')],
      connections: [stair('s1', 'a', 'b', 16), stair('s2', 'c', 'd', 16)],
      evidence: { stairs: [{ connectionId: 's1', countKind: 'counted', riserCount: 16, totalRise: 2.8 }] },
    };
    const s = item(homeLevelSuggest(three), 'LEVEL_HEIGHT')[0]!;
    expect(s.shiftsLevelIds).toEqual(['L1', 'L2']);
    expect(s.affectedStairs!.map((x) => x.connectionId)).toEqual(['s1']);
  });
});

describe('homeLevelSuggest: source ranking and conflicts', () => {
  const base = twoStoreys(3.0);
  it('stair evidence beats a conflicting StructureBuilder gap; the conflict is reported, not averaged', () => {
    const r = homeLevelSuggest({
      ...base,
      evidence: {
        stairs: [{ connectionId: 's1', countKind: 'counted', riserCount: 15, totalRise: 2.785 }],
        structureGaps: [{ lowerLevelId: 'L0', upperLevelId: 'L1', gap: 2.74 }],
      },
    });
    const [s] = item(r, 'LEVEL_HEIGHT');
    expect(s!.suggested).toBeCloseTo(2.79, 6);
    expect(s!.conflicts).toEqual(['RoomPlan kat aralığı: 274 cm']);
    expect(s!.confidence).toBe('MEDIUM');
    expect(r.storeyHeights[0]!.conflicts).toHaveLength(1);
  });
  it('agreeing sources corroborate and keep HIGH', () => {
    const r = homeLevelSuggest({
      ...base,
      evidence: {
        stairs: [{ connectionId: 's1', countKind: 'counted', riserCount: 15, totalRise: 2.78 }],
        structureGaps: [{ lowerLevelId: 'L0', upperLevelId: 'L1', gap: 2.76 }],
      },
    });
    const [s] = item(r, 'LEVEL_HEIGHT');
    expect(s!.confidence).toBe('HIGH');
    expect(s!.conflicts).toEqual([]);
    expect(s!.evidence).toHaveLength(2);
  });
  it('StructureBuilder alone is LOW; count x mean alone is MEDIUM', () => {
    const sb = homeLevelSuggest({ ...base, evidence: { structureGaps: [{ lowerLevelId: 'L0', upperLevelId: 'L1', gap: 2.74 }] } });
    expect(item(sb, 'LEVEL_HEIGHT')[0]!.confidence).toBe('LOW');
    const cmean = homeLevelSuggest({ ...base, evidence: { stairs: [{ connectionId: 's1', countKind: 'counted', riserCount: 15, meanRiser: 0.186 }] } });
    expect(item(cmean, 'LEVEL_HEIGHT')[0]!.confidence).toBe('MEDIUM');
    expect(item(cmean, 'LEVEL_HEIGHT')[0]!.suggested).toBeCloseTo(2.79, 6);
  });
  it('ambiguous stair count without a total gives no reading', () => {
    const r = homeLevelSuggest({ ...base, evidence: { stairs: [{ connectionId: 's1', countKind: 'ambiguous', riserCount: 15, meanRiser: 0.19 }] } });
    expect(item(r, 'LEVEL_HEIGHT')).toEqual([]);
  });
  it('depth ranks second only when its gates hold, otherwise last; a separate run is not measured', () => {
    const depth = (gatesPassed: boolean, sameRun = true) => ({
      depth: { gatesPassed, storeys: [{ lowerLevelId: 'L0', upperLevelId: 'L1', height: 2.8, sameRun }] },
      structureGaps: [{ lowerLevelId: 'L0', upperLevelId: 'L1', gap: 2.74 }],
    });
    expect(homeLevelSuggest({ ...base, evidence: depth(true) }).storeyHeights[0]!.chosen!.source).toBe('DEPTH_FLOOR');
    expect(homeLevelSuggest({ ...base, evidence: depth(false) }).storeyHeights[0]!.chosen!.source).toBe('STRUCTURE_BUILDER');
    const sep = homeLevelSuggest({ ...base, evidence: { depth: { gatesPassed: true, storeys: [{ lowerLevelId: 'L0', upperLevelId: 'L1', height: 2.8, sameRun: false }] } } });
    expect(sep.storeyHeights[0]!.chosen).toBeNull();
  });
});

describe('homeLevelSuggest: missing evidence', () => {
  it('says not measured, LOW, no change', () => {
    const r = homeLevelSuggest(twoStoreys());
    expect(r.storeyHeights[0]).toMatchObject({ chosen: null, suggestedDelta: null, change: 0, confidence: 'LOW' });
    const [s] = r.suggestions;
    expect(s).toMatchObject({ kind: 'NOT_MEASURED', confidence: 'LOW', autoApply: false });
    expect(s!.message).toContain('ölçülemedi');
  });
});

describe('homeLevelSuggest: split levels and raised areas', () => {
  it('a split-level home: a half-storey is SPLIT, not a storey', () => {
    const input: HomeLevelSuggestInput = {
      levels: [lv('L0', 0, 0)],
      spaces: [sp('a', 'L0'), sp('b', 'L0'), sp('c', 'L0'), sp('half', 'L0', 1.4), sp('half2', 'L0', 1.45)],
      connections: [{ id: 'k', kind: 'OPENING', spaceAId: 'c', spaceBId: 'half' }],
    };
    const r = homeLevelSuggest(input);
    expect(r.clusters.map((c) => [c.kind, c.storeyIndex, c.spaceIds.length])).toEqual([['STOREY', 0, 3], ['SPLIT', 0, 2]]);
    expect(r.clusters[1]!.relativeToStorey).toBeCloseTo(1.4, 1);
    expect(r.suggestions).toEqual([]); // data only: no apply path for a split level
  });
  it('a sunken room does not make the normal rooms a split level', () => {
    const c = homeFloorClusters([lv('L0', 0, 0)], [sp('a', 'L0'), sp('b', 'L0'), sp('c', 'L0'), sp('pit', 'L0', -0.8)]).clusters;
    expect(c.find((x) => x.spaceIds.includes('a'))!.kind).toBe('STOREY');
    expect(c.find((x) => x.spaceIds.includes('pit'))!.kind).toBe('SPLIT');
    expect(c.find((x) => x.spaceIds.includes('a'))!.relativeToStorey).toBe(0);
  });
  it('a room with a 30 cm raised area stays one level', () => {
    const r = homeLevelSuggest({
      levels: [lv('L0', 0, 0)],
      spaces: [sp('salon', 'L0', 0, { room: { name: 'Salon', raisedAreas: [{ elevation: 0.3 }] } }), sp('kitchen', 'L0')],
    });
    expect(r.clusters).toHaveLength(1);
    expect(r.suggestions).toEqual([]);
    expect(r.raisedAreaNotes).toEqual([{ spaceId: 'salon', elevations: [0.3], max: 0.3, newLevel: false, tall: false, source: 'MODEL' }]);
  });
  it('measured raised areas replace the model values and a tall one is flagged but still no level', () => {
    const r = homeLevelSuggest({
      levels: [lv('L0', 0, 0)],
      spaces: [sp('salon', 'L0', 0, { room: { raisedAreas: [{ elevation: 0.1 }] } })],
      evidence: { raisedAreas: [{ spaceId: 'salon', elevations: [0.3, 0.55] }] },
    });
    expect(r.raisedAreaNotes[0]).toMatchObject({ max: 0.55, tall: true, source: 'MEASURED', newLevel: false });
    expect(r.clusters).toHaveLength(1);
  });
  it('a room whose whole floor is 30 cm up is an offset inside the storey, no new level', () => {
    const r = homeFloorClusters([lv('L0', 0, 0)], [sp('a', 'L0'), sp('b', 'L0', 0.3)]);
    expect(r.clusters).toHaveLength(1);
    expect(r.spaceFloors.find((f) => f.spaceId === 'b')!.offsetFromStorey).toBeCloseTo(0.15, 6); // base = mean of the two middle floors
  });
  it('flags a level holding rooms of two storeys and two levels at one height', () => {
    const mixed = homeLevelSuggest({ levels: [lv('L0', 0, 0)], spaces: [sp('a', 'L0'), sp('b', 'L0', 3)] });
    expect(item(mixed, 'LEVEL_MISMATCH')).toHaveLength(1);
    const flat = homeLevelSuggest({ levels: [lv('L0', 0, 0), lv('L1', 1, 0.1)], spaces: [sp('a', 'L0'), sp('b', 'L1')] });
    expect(item(flat, 'LEVEL_MISMATCH')[0]!.message).toContain('tek kat');
  });
});

describe('homeLevelSuggest: room offsets from depth', () => {
  const base: HomeLevelSuggestInput = { levels: [lv('L0', 0, 0)], spaces: [sp('study', 'L0', 0, { room: { name: 'Çalışma' } })] };
  it('offers an offset of 12 cm below, HIGH only when gated and in one run; under 5 cm nothing', () => {
    const mk = (offset: number, gatesPassed: boolean, sameRun = true) => homeLevelSuggest({ ...base, evidence: { depth: { gatesPassed, spaces: [{ spaceId: 'study', offset, sameRun }] } } });
    const hi = item(mk(-0.12, true), 'SPACE_OFFSET')[0]!;
    expect(hi.confidence).toBe('HIGH');
    expect(hi.message).toContain('12 cm aşağıda');
    expect(item(mk(-0.12, false), 'SPACE_OFFSET')[0]!.confidence).toBe('LOW');
    expect(item(mk(-0.12, true, false), 'SPACE_OFFSET')[0]!.confidence).toBe('LOW');
    expect(item(mk(-0.03, true), 'SPACE_OFFSET')).toEqual([]);
  });
});

describe('homeLevelSuggest: evim fixture', () => {
  const f = evim as unknown as { levels: { id: string; sortOrder: number; elevation: number }[]; spaces: HomeLevelSuggestInput['spaces']; connections: HomeLevelSuggestInput['connections'] };
  const stairConn = f.connections!.find((c) => c.kind === 'STAIR')!;
  it('two storeys by clustering; 15-riser stair evidence corrects 325.8 cm to the measured floor-to-floor', () => {
    const r = homeLevelSuggest({
      levels: f.levels, spaces: f.spaces, connections: f.connections,
      evidence: { stairs: [{ connectionId: stairConn.id, countKind: 'counted', riserCount: 15, totalRise: 2.785 }], structureGaps: [{ lowerLevelId: f.levels[0]!.id, upperLevelId: f.levels[1]!.id, gap: 2.74 }] },
    });
    expect(r.clusters.filter((c) => c.kind === 'STOREY')).toHaveLength(2);
    expect(r.clusters.filter((c) => c.kind === 'SPLIT')).toEqual([]);
    const [s] = item(r, 'LEVEL_HEIGHT');
    const upperB = f.spaces.find((x) => x.id === stairConn.spaceBId)!;
    expect(s!.suggested).toBeCloseTo(Math.round((2.785 - upperB.elevation + f.spaces.find((x) => x.id === stairConn.spaceAId)!.elevation) * 100) / 100, 6);
    expect(s!.conflicts).toHaveLength(1);
    expect(s!.confidence).toBe('MEDIUM');
    expect(s!.autoApply).toBe(false);
  });
});

const deepFreeze = <T,>(o: T): T => {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    Object.values(o as object).forEach(deepFreeze);
  }
  return o;
};

describe('homeLevelSuggest: review fixes', () => {
  it('B1: OUTDOOR spaces are not clustered and do not move the band floor', () => {
    const r = homeLevelSuggest({
      levels: [lv('L0', 0, 0)],
      spaces: [sp('a', 'L0'), sp('b', 'L0'), sp('garden', 'L0', -0.6, { kind: 'OUTDOOR' }), sp('terrace', 'L0', -0.15, { kind: 'OUTDOOR' })],
    });
    expect(r.clusters).toHaveLength(1);
    expect(r.clusters[0]!.spaceIds.sort()).toEqual(['a', 'b']);
    expect(r.clusters[0]!.floorY).toBe(0);
    expect(r.spaceFloors.map((f) => f.spaceId).sort()).toEqual(['a', 'b']);
    expect(r.suggestions).toEqual([]);
  });

  it('B3: a reversed stair (A on the upper level) gives the same reading as the forward one', () => {
    const ev = { stairs: [{ connectionId: 's1', countKind: 'counted' as const, riserCount: 15, totalRise: 2.785 }] };
    const fwd = homeLevelSuggest({ ...twoStoreys(), spaces: [sp('hall', 'L0', 0.1), sp('landing', 'L1', -0.06)], evidence: ev });
    const rev = homeLevelSuggest({ ...twoStoreys(), spaces: [sp('hall', 'L0', 0.1), sp('landing', 'L1', -0.06)], connections: [stair('s1', 'landing', 'hall')], evidence: ev });
    const a = item(fwd, 'LEVEL_HEIGHT')[0]!;
    const b = item(rev, 'LEVEL_HEIGHT')[0]!;
    // rise = upper floor - lower floor = L1 - 0 - 0.06 - 0.1 = 2.785
    expect(a.suggested).toBeCloseTo(2.95, 6);
    expect(b.suggested).toBe(a.suggested);
    expect(b.affectedStairs![0]!.riseBefore).toBeCloseTo(3.06 - 0.06 - 0.1, 6);
  });

  it('raised stair-bottom space: the 30 cm raised hall is part of the stair rise', () => {
    const r = homeLevelSuggest({
      ...twoStoreys(), spaces: [sp('hall', 'L0', 0.3), sp('landing', 'L1')],
      evidence: { stairs: [{ connectionId: 's1', countKind: 'counted', riserCount: 15, totalRise: 2.785 }] },
    });
    expect(item(r, 'LEVEL_HEIGHT')[0]!.suggested).toBeCloseTo(3.09, 6);
  });

  it('B2: a stair across a non-adjacent pair is reported, not turned into a storey height; adjacent pairs stay NOT_MEASURED', () => {
    const r = homeLevelSuggest({
      levels: [lv('L0', 0, 0), lv('L1', 1, 3), lv('L2', 2, 6)],
      spaces: [sp('a', 'L0'), sp('b', 'L1'), sp('c', 'L2')],
      connections: [stair('s1', 'a', 'c', 30)],
      evidence: { stairs: [{ connectionId: 's1', countKind: 'counted', riserCount: 30, totalRise: 5.6 }] },
    });
    expect(item(r, 'LEVEL_HEIGHT')).toEqual([]);
    const [m] = item(r, 'MULTI_STOREY_SPAN');
    expect(m).toMatchObject({ span: 5.6, betweenLevelIds: ['L1'], levelId: 'L2' });
    expect(item(r, 'NOT_MEASURED').map((x) => x.id)).toEqual(['not-measured:L0:L1', 'not-measured:L1:L2']);
  });

  it('N1: equal-rank conflicting STAIR_TOTAL readings are ordered by connection id, whatever the input order', () => {
    const mk = (order: 'ab' | 'ba') => {
      const stairs = [
        { connectionId: 'sB', countKind: 'counted' as const, riserCount: 15, totalRise: 2.9 },
        { connectionId: 'sA', countKind: 'counted' as const, riserCount: 15, totalRise: 2.785 },
      ];
      const conns = [stair('sB', 'hall', 'landing'), stair('sA', 'living', 'bed')];
      return homeLevelSuggest({
        ...twoStoreys(),
        connections: order === 'ab' ? conns : [...conns].reverse(),
        evidence: { stairs: order === 'ab' ? stairs : [...stairs].reverse() },
      });
    };
    const x = mk('ab');
    const y = mk('ba');
    expect(item(x, 'LEVEL_HEIGHT')[0]).toEqual(item(y, 'LEVEL_HEIGHT')[0]);
    const s = item(x, 'LEVEL_HEIGHT')[0]!;
    expect(s.suggested).toBeCloseTo(2.79, 6);
    expect(s.conflicts).toEqual(['merdiven ölçüsü: 290 cm']);
    expect(s.confidence).toBe('MEDIUM');
  });

  it('uneven 4 storeys plus a basement: one suggestion per pair, unique ids, floor order from elevations not sortOrder', () => {
    const levels = [lv('L2', 9, 5.6), lv('B', 5, -2.7), lv('L0', 7, 0), lv('L1', 3, 2.9), lv('L3', 1, 8.6)];
    const spaces = levels.flatMap((l) => [sp(`${l.id}a`, l.id), sp(`${l.id}b`, l.id)]);
    const gaps = [
      { lowerLevelId: 'B', upperLevelId: 'L0', gap: 2.6 },
      { lowerLevelId: 'L0', upperLevelId: 'L1', gap: 3.1 },
      { lowerLevelId: 'L1', upperLevelId: 'L2', gap: 2.8 },
      { lowerLevelId: 'L2', upperLevelId: 'L3', gap: 3.5 },
    ];
    const r = homeLevelSuggest({ levels, spaces, evidence: { structureGaps: gaps } });
    expect(r.clusters.map((c) => c.storeyIndex)).toEqual([0, 1, 2, 3, 4]);
    const hs = item(r, 'LEVEL_HEIGHT');
    expect(hs.map((h) => h.id)).toEqual(['level-height:B:L0', 'level-height:L0:L1', 'level-height:L1:L2', 'level-height:L2:L3']);
    expect(new Set(hs.map((h) => h.id)).size).toBe(4);
    expect(hs[1]!.shiftsLevelIds).toEqual(['L1', 'L2', 'L3']);
    expect(hs[1]!.change).toBeCloseTo(0.2, 6);
  });

  it('band boundary: floors 0.45 m apart share a band, 0.46 m apart do not', () => {
    const at = (d: number) => homeFloorClusters([lv('L0', 0, 0)], [sp('a', 'L0'), sp('b', 'L0', -d)]).clusters;
    expect(at(0.45)).toHaveLength(1);
    expect(at(0.46)).toHaveLength(2);
  });

  it('negative or zero readings are dropped', () => {
    const r = homeLevelSuggest({ ...twoStoreys(), evidence: { structureGaps: [{ lowerLevelId: 'L1', upperLevelId: 'L0', gap: -1 }] } });
    expect(r.storeyHeights[0]!.chosen).toBeNull();
  });

  it('never mutates a frozen input', () => {
    const input = deepFreeze({ ...twoStoreys(), evidence: { stairs: [{ connectionId: 's1', countKind: 'counted' as const, riserCount: 15, totalRise: 2.785 }], raisedAreas: [{ spaceId: 'hall', elevations: [0.3] }] } });
    expect(() => homeLevelSuggest(input)).not.toThrow();
  });
});
