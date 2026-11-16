import { describe, expect, it } from 'vitest';
import evim from './__fixtures__/evimStairHome.json';
import { createStairEditorState, stairEditorOnlySolidConflicts, stairEditorReducer, stairEditorSavePayload, stairEditorValidation, stairEditorWarnings } from './stairEditor';
import { stairFootprintCentre } from './stairDefaults';
import type { HomePlanInput } from './homePlan';

/** Owner's retest on the Evim U / winders stair: adding a column and dragging the stair out of its room. */
const ctx = evim as unknown as HomePlanInput;
const connection = evim.connections[0] as unknown as Parameters<typeof createStairEditorState>[1] extends { connection?: infer C } | undefined ? C : never;
const open = () => createStairEditorState(ctx, { connection });
const codes = (s: ReturnType<typeof open>) => [...new Set(stairEditorValidation(s, ctx).issues.map((i) => i.code))];

describe('Evim stair with a column (retest 5)', () => {
  it('the stored stair already touches two outer walls; those are the only blockers and the advisory notes never block', () => {
    const edited = stairEditorReducer(open(), { type: 'setColumn', size: 0.3 }, ctx);
    expect(edited.draft.well?.column?.size).toBe(0.3);
    // Errors: solid conflicts only (offered through "yine de kaydet"); the comfort / structural notes are warnings.
    expect(codes(edited)).toEqual(['STAIR_SOLID_CONFLICT']);
    expect(stairEditorWarnings(edited, ctx).map((w) => w.code)).toContain('STRUCTURAL_NOTE');
    expect(stairEditorOnlySolidConflicts(edited, ctx)).toBe(true);
    expect(stairEditorSavePayload(edited, ctx)).toBeNull();
    expect(stairEditorSavePayload(edited, ctx, { acknowledgeConflicts: true })).toMatchObject({ acknowledgeConflicts: true });
  });
  it('a column that fits the gap saves plainly once the stair clears the walls (gap 30 cm, column 20 cm, no solid conflict)', () => {
    const base = open();
    const s = { ...base, draft: { ...base.draft, flightGap: 0.3, well: { mode: 'COLUMN' as const, column: { shape: 'ROUND' as const, size: 0.2 } } } };
    expect(codes(s)).toEqual([]);
    expect(stairEditorSavePayload(s, ctx)).not.toBeNull();
    expect(stairEditorWarnings(s, ctx).some((w) => w.code === 'STRUCTURAL_NOTE')).toBe(true); // a warning, not an error
  });
  it('Göz = Kolon from an open well also leaves only solid conflicts as blockers', () => {
    let s = stairEditorReducer(open(), { type: 'setWellMode', mode: 'OPEN' }, ctx);
    s = stairEditorReducer(s, { type: 'setWellMode', mode: 'COLUMN' }, ctx);
    expect(s.draft.well?.mode).toBe('COLUMN');
    expect(codes(s).every((c) => c === 'STAIR_SOLID_CONFLICT')).toBe(true);
  });
});

describe('Evim stair dragged out of its room (retest 2)', () => {
  it('lists STAIR_FOOTPRINT_OUTSIDE_ROOM at every drag point outside the lower room and gives no save payload', () => {
    const base = open();
    const c = stairFootprintCentre(base.draft, 0, 2.8);
    let s = stairEditorReducer(base, { type: 'dragStart' }, ctx);
    for (const dx of [0.5, 1.5, 3, 6]) {
      s = stairEditorReducer(s, { type: 'moveCentreTo', point: [c[0] + dx, c[1]] }, ctx);
      expect(codes(s)).toContain('STAIR_FOOTPRINT_OUTSIDE_ROOM');
      expect(stairEditorSavePayload(s, ctx)).toBeNull();
      expect(stairEditorSavePayload(s, ctx, { acknowledgeConflicts: true })).toBeNull(); // never acknowledgeable
      expect(stairEditorOnlySolidConflicts(s, ctx)).toBe(false);
    }
  });
});
