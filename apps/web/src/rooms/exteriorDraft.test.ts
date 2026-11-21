import { describe, expect, it } from 'vitest';
import { HomeExteriorSchema, type HomeExterior } from '@keyif/scene-schema';
import { layerOwnEdits, parseDecimal, pruneDoors, rebaseExterior, sameExterior, setDoorAnswer, setFloorAboveGround, setRoofNumber, setRoofType } from './exteriorDraft';

/** Every object the editing helpers produce is a valid `HomeExterior` (what the API accepts). */
const valid = (ex: HomeExterior): HomeExterior => {
  const parsed = HomeExteriorSchema.safeParse(ex);
  expect(parsed.success, JSON.stringify(parsed.success ? '' : parsed.error.issues)).toBe(true);
  return ex;
};

describe('setRoofType', () => {
  it('writes the type with the schema default scope on a home that has no settings yet', () => {
    for (const type of ['GABLE', 'HIP', 'SHED', 'FLAT'] as const) {
      expect(valid(setRoofType(null, type))).toEqual({ v: 1, roof: { type, scope: 'TOP' } });
    }
  });

  it('keeps every field the card does not edit (plot, finishes, ridge, scope, doors) and the typed numbers of a pitched roof', () => {
    const ex: HomeExterior = {
      v: 1,
      roof: { type: 'GABLE', scope: 'ALL', pitchDeg: 40, overhang: 0.7, ridge: 'SHORT' },
      plot: { style: 'CITY', seed: 7 },
      facade: { frames: '#112233' },
      doors: { a: 'BALCONY' },
    };
    const next = valid(setRoofType(ex, 'HIP'));
    expect(next).toEqual({ ...ex, roof: { type: 'HIP', scope: 'ALL', pitchDeg: 40, overhang: 0.7, ridge: 'SHORT' } });
    expect(ex.roof!.type).toBe('GABLE'); // the input is never mutated
  });

  it('a flat roof drops the pitch, the eave, the ridge and the fall (they do not apply)', () => {
    const ex: HomeExterior = { v: 1, roof: { type: 'SHED', scope: 'TOP', pitchDeg: 20, overhang: 0.3, ridge: 'LONG', fall: 90, parapet: 0.6 } };
    expect(valid(setRoofType(ex, 'FLAT'))).toEqual({ v: 1, roof: { type: 'FLAT', scope: 'TOP', parapet: 0.6 } });
  });
});

describe('setRoofNumber', () => {
  it('a typed pitch or eave on a home with no roof chosen writes the effective default type (gable) with it', () => {
    expect(valid(setRoofNumber(null, 'pitchDeg', 40))).toEqual({ v: 1, roof: { type: 'GABLE', scope: 'TOP', pitchDeg: 40 } });
    expect(valid(setRoofNumber(null, 'overhang', 0.8))).toEqual({ v: 1, roof: { type: 'GABLE', scope: 'TOP', overhang: 0.8 } });
  });

  it('an emptied field removes its key (the engine default applies again)', () => {
    const ex: HomeExterior = { v: 1, roof: { type: 'HIP', scope: 'TOP', pitchDeg: 35, overhang: 0.4 } };
    expect(valid(setRoofNumber(ex, 'pitchDeg', undefined))).toEqual({ v: 1, roof: { type: 'HIP', scope: 'TOP', overhang: 0.4 } });
    expect(valid(setRoofNumber(setRoofNumber(ex, 'pitchDeg', undefined), 'overhang', undefined))).toEqual({ v: 1, roof: { type: 'HIP', scope: 'TOP' } });
  });
});

describe('setFloorAboveGround', () => {
  it('writes ground.floorAboveGround; zero or empty means the default and leaves no key', () => {
    expect(valid(setFloorAboveGround(null, 6.5))).toEqual({ v: 1, ground: { floorAboveGround: 6.5 } });
    expect(valid(setFloorAboveGround({ v: 1, ground: { floorAboveGround: 6.5 } }, 0))).toEqual({ v: 1 });
    expect(valid(setFloorAboveGround({ v: 1, ground: { floorAboveGround: 6.5 }, roof: { type: 'FLAT', scope: 'TOP' } }, undefined))).toEqual({ v: 1, roof: { type: 'FLAT', scope: 'TOP' } });
  });
});

describe('door answers', () => {
  it('sets and changes the answer per opening id and prunes stale keys (an empty map leaves no key)', () => {
    let ex = valid(setDoorAnswer(null, 'd1', 'BALCONY'));
    expect(ex).toEqual({ v: 1, doors: { d1: 'BALCONY' } });
    ex = valid(setDoorAnswer(ex, 'd2', 'UNSCANNED_ROOM'));
    ex = valid(setDoorAnswer(ex, 'd1', 'EXTERIOR_DOOR'));
    expect(ex.doors).toEqual({ d1: 'EXTERIOR_DOOR', d2: 'UNSCANNED_ROOM' });
    expect(pruneDoors(ex, ['d2'])).toEqual({ v: 1, doors: { d1: 'EXTERIOR_DOOR' } });
    expect(valid(pruneDoors(ex, ['d1', 'd2']))).toEqual({ v: 1 });
    expect(pruneDoors(ex, [])).toBe(ex); // nothing to prune: the same object
  });
});

describe('sameExterior', () => {
  it('compares after the schema defaults are filled in, so a stored object and the card draft with the same meaning are equal', () => {
    const stored = { v: 1, roof: { type: 'HIP', scope: 'TOP', pitchDeg: 30 } } as HomeExterior;
    const draft = { v: 1, roof: { pitchDeg: 30, type: 'HIP' } } as unknown as HomeExterior; // no scope yet (the API stores it with the default)
    expect(sameExterior(stored, draft)).toBe(true);
    expect(sameExterior(null, null)).toBe(true);
    expect(sameExterior(null, { v: 1 })).toBe(false);
    expect(sameExterior(stored, { ...stored, roof: { ...stored.roof!, pitchDeg: 31 } })).toBe(false);
  });
});

describe('parseDecimal', () => {
  it('reads a typed number (comma or point), an empty field as "none" and anything else as invalid', () => {
    expect(parseDecimal('')).toBeNull();
    expect(parseDecimal('  ')).toBeNull();
    expect(parseDecimal('32')).toBe(32);
    expect(parseDecimal('0,5')).toBe(0.5);
    expect(parseDecimal('2.75')).toBe(2.75);
    expect(parseDecimal('abc')).toBe('invalid');
    expect(parseDecimal('1,2,3')).toBe('invalid');
    expect(parseDecimal('-4')).toBe('invalid');
    expect(parseDecimal('1e3')).toBe('invalid');
  });
});

describe('rebaseExterior (a draft over a saved value that moved)', () => {
  const A = 'a-door', B = 'b-door';
  const roof = (type: 'GABLE' | 'HIP' | 'SHED' | 'FLAT', extra: Record<string, unknown> = {}) => ({ type, scope: 'TOP' as const, ...extra });

  it('is the draft itself while the saved value is what it was started on', () => {
    const base: HomeExterior = { v: 1, roof: roof('GABLE') };
    const draft = setRoofNumber(base, 'pitchDeg', 35);
    expect(rebaseExterior(base, draft, { v: 1, roof: roof('GABLE') })).toEqual({ kind: 'same', value: draft });
  });

  it('lays own edits over other fields that changed: pitch (roof) + a door answer saved elsewhere', () => {
    const base: HomeExterior | null = null;
    const draft = setRoofNumber(null, 'pitchDeg', 35);
    const current: HomeExterior = { v: 1, doors: { [A]: 'BALCONY' } };
    const r = rebaseExterior(base, draft, current);
    expect(r.kind).toBe('rebased');
    expect(r.value).toEqual({ v: 1, roof: roof('GABLE', { pitchDeg: 35 }), doors: { [A]: 'BALCONY' } });
    expect(HomeExteriorSchema.safeParse(r.value).success).toBe(true);
  });

  it('door answers merge one by one: my answer for one door and theirs for another both stay', () => {
    const base: HomeExterior = { v: 1, doors: { [A]: 'BALCONY' } };
    const r = rebaseExterior(base, setDoorAnswer(base, B, 'EXTERIOR_DOOR'), { v: 1, doors: { [A]: 'UNSCANNED_ROOM' } });
    expect(r).toEqual({ kind: 'rebased', value: { v: 1, doors: { [A]: 'UNSCANNED_ROOM', [B]: 'EXTERIOR_DOOR' } } });
  });

  it('is a conflict when both changed the same field to different values (the whole roof is one field), and not when to the same value', () => {
    const base: HomeExterior = { v: 1, roof: roof('GABLE') };
    const mine = setRoofType(base, 'HIP');
    expect(rebaseExterior(base, mine, { v: 1, roof: roof('SHED') })).toEqual({ kind: 'conflict', value: mine });
    expect(rebaseExterior(base, mine, { v: 1, roof: roof('GABLE', { pitchDeg: 20 }) }).kind).toBe('conflict');
    expect(rebaseExterior(base, mine, { v: 1, roof: roof('HIP') })).toEqual({ kind: 'rebased', value: { v: 1, roof: roof('HIP') } }); // already there
  });

  it('a removal of mine against a change of theirs is a conflict; a removal of mine against an unrelated change goes through', () => {
    const base: HomeExterior = { v: 1, roof: roof('GABLE'), ground: { floorAboveGround: 2 } };
    const mine = setFloorAboveGround(base, undefined);
    expect(rebaseExterior(base, mine, { v: 1, roof: roof('GABLE'), ground: { floorAboveGround: 3 } }).kind).toBe('conflict');
    expect(rebaseExterior(base, mine, { v: 1, roof: roof('HIP'), ground: { floorAboveGround: 2 } })).toEqual({ kind: 'rebased', value: { v: 1, roof: roof('HIP') } });
  });

  it('keeps fields the card does not edit (plot, finishes) of the new saved value', () => {
    const base: HomeExterior = { v: 1, plot: { style: 'SUBURB', seed: 5 } };
    const r = rebaseExterior(base, setRoofType(base, 'FLAT'), { v: 1, plot: { style: 'SUBURB', seed: 9 } });
    expect(r.value).toEqual({ v: 1, plot: { style: 'SUBURB', seed: 9 }, roof: roof('FLAT') });
  });
});

describe('layerOwnEdits (the draft after the user was told about a clash)', () => {
  it('the user wins the field both changed and keeps the other device\'s other fields', () => {
    const base: HomeExterior = { v: 1, roof: { type: 'GABLE', scope: 'TOP' } };
    const draft = setRoofType(base, 'HIP');
    const current: HomeExterior = { v: 1, roof: { type: 'SHED', scope: 'TOP' }, doors: { a: 'BALCONY' } };
    expect(layerOwnEdits(base, draft, current)).toEqual({ v: 1, roof: { type: 'HIP', scope: 'TOP' }, doors: { a: 'BALCONY' } });
  });
  it('without a clash it is the rebase', () => {
    const base: HomeExterior | null = null;
    expect(layerOwnEdits(base, setRoofNumber(null, 'pitchDeg', 35), { v: 1, doors: { a: 'BALCONY' } })).toEqual(rebaseExterior(base, setRoofNumber(null, 'pitchDeg', 35), { v: 1, doors: { a: 'BALCONY' } }).value);
  });
});
