import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CEILING_PLAN_CONFLICTS, OTHER_CONFLICTS } from './planCeilingConflicts';

describe('the conflict codes of a design, sorted for the ceiling plan', () => {
  it('every code is in exactly one of the two groups: sort a new code into one of them', () => {
    const source = readFileSync(fileURLToPath(new URL('./designZones.ts', import.meta.url)), 'utf8');
    const union = source.slice(source.indexOf('export type DesignIssueCode ='), source.indexOf('export interface DesignZoneIssue'));
    const codes = [...union.matchAll(/^ {2}\| '([A-Z_]+)'/gm)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(50);
    expect([...CEILING_PLAN_CONFLICTS, ...OTHER_CONFLICTS].sort()).toEqual([...codes].sort());
  });

  it('a light line, a ceiling opening and a ceiling zone are on the ceiling side; walls, joinery, recesses and stair lights are not', () => {
    expect(CEILING_PLAN_CONFLICTS).toEqual(expect.arrayContaining(['LIGHT_SLOT_CROSSES_PLANE', 'CEILING_OPENING_CLEARANCE', 'DESIGN_ZONE_SPANS_PLANES', 'DESIGN_FRAME_CONFLICT', 'DESIGN_ZONE_GEOMETRY']));
    expect(OTHER_CONFLICTS).toEqual(expect.arrayContaining(['WALL_ZONE_BLOCKS_OPENING', 'NEW_WALL_OVERLAPS_SOLID', 'JOINERY_OVER_OPENING', 'RECESS_OVERLAP', 'STAIR_LIGHT_NO_WALL', 'DESIGN_ZONE_SPANS_LEVELS']));
  });
});
