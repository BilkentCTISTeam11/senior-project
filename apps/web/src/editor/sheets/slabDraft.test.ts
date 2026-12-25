import { describe, expect, it } from 'vitest';
import type { CeilingArea, CeilingFrame, FrameStep, RoomDocument } from '@keyif/scene-schema';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { isFrameIssue, NO_TRANSITION } from './ceilingTransitionDraft';
import { frameFromSection, fieldsFromProfile, frameIssueKey, lipBlock, profileFromFields, sameProfile, switchSection } from './frameProfileDraft';
import { addHole, rectToSplit, type EditableArea } from '@keyif/scene-engine';
import { replaceAreaRow } from '../areaEdit/areaEditDraft';
import { updateRow, areaIssueKey, frameRowFromFrame, listDraftFromRoom, parseFrameRow, parseLists, parseRow, rowFromArea, toWire, wireShapes } from './areaListDraft';

/** LV-8d-3 (8d-3b): the pure side of the cove lip, the area thickness text, the wire and the marker, and the copy. */
const floor: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]];
const step = (run: number, drop: number, thickness?: number): FrameStep => ({ run, drop, ...(thickness !== undefined ? { thickness } : {}) });
const room = (ceilingAreas: CeilingArea[] = [], ceilingFrame?: CeilingFrame): Pick<RoomDocument, 'raisedAreas' | 'ceilingAreas' | 'ceilingFrame'> => ({ raisedAreas: [], ceilingAreas, ...(ceilingFrame ? { ceilingFrame } : {}) });
const frame = (profile: FrameStep[]): CeilingFrame => ({ width: profile.reduce((s, e) => s + e.run, 0), elevation: Math.max(...profile.map((e) => e.drop)), profile });
const LIP = { on: true, run: '7', thickness: '3' };

describe('cove lip texts', () => {
  it('each option appends the lip entry after its last flat band', () => {
    expect(profileFromFields({ section: 'SALON', salon: ['40', '30', '20'], lip: LIP })).toEqual([step(0.4, 0.2), step(0.3, 0.2), step(0.07, 0.2, 0.03)]);
    expect(profileFromFields({ section: 'DOUBLE', double: ['30', '25', '30', '20'], lip: LIP })).toEqual([step(0, 0.25), step(0.3, 0.25), step(0, 0.2), step(0.3, 0.2), step(0.07, 0.2, 0.03)]);
    expect(profileFromFields({ section: 'PLAIN', lip: LIP }, { width: '30', elevation: '15' })).toEqual([step(0, 0.15), step(0.3, 0.15), step(0.07, 0.15, 0.03)]);
    // off: no lip entry
    expect(profileFromFields({ section: 'SALON', salon: ['40', '30', '20'], lip: { ...LIP, on: false } })).toEqual([step(0.4, 0.2), step(0.3, 0.2)]);
    expect(profileFromFields({ section: 'SALON', salon: ['40', '30', '20'], lip: { on: true, run: 'x', thickness: '3' } })).toBe('numbers');
  });

  it('a plain frame with no lip stays the legacy frame; with a lip it is a profile; a slope or a drop under 15 cm is refused', () => {
    expect(frameFromSection({ section: 'PLAIN', width: '30', elevation: '15', transition: NO_TRANSITION })).toBeNull();
    expect(frameFromSection({ section: 'PLAIN', lip: LIP, width: '30', elevation: '15', transition: NO_TRANSITION })).toMatchObject({ width: 0.37, elevation: 0.15 });
    expect(frameFromSection({ section: 'PLAIN', lip: LIP, width: '30', elevation: '15', transition: { kind: 'CHAMFER', runCm: '10', storedRun: null } })).toBe('lipSlope');
    expect(frameFromSection({ section: 'PLAIN', lip: LIP, width: '30', elevation: '14', transition: NO_TRANSITION })).toBe('lipDrop');
    expect(frameFromSection({ section: 'SALON', salon: ['40', '30', '14.9'], lip: LIP })).toBe('lipDrop');
    expect(frameFromSection({ section: 'SALON', salon: ['40', '30', '15'], lip: LIP })).not.toBe('lipDrop');
    expect(frameFromSection({ section: 'SALON', salon: ['40', '30', '14'], lip: { ...LIP, on: false } })).toMatchObject({ elevation: 0.14 }); // no lip, no limit
  });

  it('lipBlock: a plain frame with a slope, a zero or missing ledge', () => {
    expect(lipBlock({ width: '30', transition: NO_TRANSITION })).toBeNull();
    expect(lipBlock({ width: '30', transition: { kind: 'FULL', runCm: '', storedRun: null } })).toBe('slope');
    expect(lipBlock({ width: '0', transition: NO_TRANSITION })).toBe('noLedge');
    expect(lipBlock({ width: '30', section: 'SALON', salon: ['40', '0', '20'] })).toBe('noLedge');
    expect(lipBlock({ width: '30', section: 'DOUBLE', double: ['30', '25', '', '12'] })).toBe('noLedge');
    expect(lipBlock({ width: '30', section: 'CUSTOM' })).toBeNull();
  });

  it('a stored cove opens as its option with the lip ticked (and Düz çerçeve with its own width and drop); anything else as Özel with the thickness on its last step', () => {
    expect(fieldsFromProfile([step(0, 0.2), step(0.5, 0.2), step(0.07, 0.2, 0.03)])).toMatchObject({ section: 'PLAIN', plain: { width: '50', drop: '20' }, lip: { on: true, run: '7', thickness: '3' } });
    expect(fieldsFromProfile([step(0.4, 0.2), step(0.3, 0.2), step(0.07, 0.2, 0.03)])).toMatchObject({ section: 'SALON', salon: ['40', '30', '20'], lip: { on: true } });
    expect(fieldsFromProfile([step(0, 0.25), step(0.3, 0.25), step(0, 0.2), step(0.3, 0.2), step(0.07, 0.2, 0.03)])).toMatchObject({ section: 'DOUBLE', double: ['30', '25', '30', '20'], lip: { on: true } });
    const custom = fieldsFromProfile([step(0.3, 0.2), step(0.2, 0.3), step(0.3, 0.3), step(0.07, 0.3, 0.03)]);
    expect(custom.section).toBe('CUSTOM');
    expect(custom.steps[3]).toEqual({ run: '7', drop: '30', thickness: '3' });
    expect(custom.lip).toBeUndefined();
    // no lip: a plain tray is not a profile row, the salon is unchanged
    expect(fieldsFromProfile([step(0.4, 0.2), step(0.3, 0.2)])).toMatchObject({ section: 'SALON' });
    expect(fieldsFromProfile([step(0.4, 0.2), step(0.3, 0.2)]).lip).toBeUndefined();
  });

  it('frameRowFromFrame: the stored cove row round trips to the very stored object; an edit builds a new frame', () => {
    const stored = frame([step(0, 0.2), step(0.5, 0.2), step(0.07, 0.2, 0.03)]);
    const row = frameRowFromFrame(stored);
    expect(row).toMatchObject({ section: 'PLAIN', width: '50', elevation: '20', lip: { on: true } });
    expect(parseFrameRow(row)).toBe(stored);
    expect(parseFrameRow({ ...row, lip: { ...row.lip!, thickness: '4' } })).toMatchObject({ profile: [step(0, 0.2), step(0.5, 0.2), step(0.07, 0.2, 0.04)] });
    expect(parseFrameRow({ ...row, lip: { ...row.lip!, on: false } })).toEqual({ width: 0.5, elevation: 0.2 });
    expect(parseFrameRow({ ...row, elevation: '10' })).toBe('lipDrop');
  });

  it('switching to Özel keeps a ticked lip as the thickness of the last step', () => {
    const next = switchSection({ width: '30', elevation: '20', section: 'SALON', salon: ['40', '30', '20'], lip: LIP }, 'CUSTOM');
    expect(next.steps).toEqual([{ run: '40', drop: '20' }, { run: '30', drop: '20' }, { run: '7', drop: '20', thickness: '3' }]);
    const plain = switchSection({ width: '30', elevation: '20', lip: LIP }, 'CUSTOM');
    expect(plain.steps?.[2]).toEqual({ run: '7', drop: '20', thickness: '3' });
  });

  it('sameProfile compares the thickness too', () => {
    expect(sameProfile([step(0.3, 0.2, 0.03)], [step(0.3, 0.2, 0.03)])).toBe(true);
    expect(sameProfile([step(0.3, 0.2, 0.03)], [step(0.3, 0.2, 0.0304)])).toBe(false);
    expect(sameProfile([step(0.3, 0.2, 0.03)], [step(0.3, 0.2, 0.04)])).toBe(false);
    expect(sameProfile([step(0.3, 0.2, 0.03)], [step(0.3, 0.2)])).toBe(false);
  });
});

describe('area thickness text', () => {
  const base: CeilingArea = { id: 'a', x: 4, z: 3, width: 1.2, depth: 1, elevation: 0.3 };
  it('an area without a thickness has no key; an untouched row returns the very area; a typed value sets it; an empty text clears it', () => {
    expect(rowFromArea('ceiling', base).thickness).toBeUndefined();
    const stored = { ...base, thickness: 0.0525 };
    const row = rowFromArea('ceiling', stored);
    expect(row.thickness).toBe('5.3');
    expect(parseRow(row, floor)).toBe(stored); // the stored 0.0525 is kept exactly while the text is untouched
    expect(parseRow({ ...row, thickness: '6' }, floor)).toMatchObject({ thickness: 0.06 });
    const cleared = parseRow({ ...row, thickness: '' }, floor) as CeilingArea;
    expect(cleared).not.toHaveProperty('thickness');
    expect(parseRow({ ...rowFromArea('ceiling', base), thickness: '4' }, floor)).toMatchObject({ thickness: 0.04 });
    expect(parseRow({ ...row, thickness: 'x' }, floor)).toBe('numbers');
    expect(parseRow({ ...row, thickness: '-1' }, floor)).toBe('numbers');
  });
  it('editing the rectangle keeps the stored thickness; the height edit too', () => {
    const row = rowFromArea('ceiling', { ...base, thickness: 0.05 });
    expect(parseRow({ ...row, rect: { ...row.rect!, x: '500' } }, floor)).toMatchObject({ x: 5, thickness: 0.05 });
    expect(parseRow({ ...row, elevation: '25' }, floor)).toMatchObject({ elevation: 0.25, thickness: 0.05 });
  });
});

describe('the wire and the marker', () => {
  const cloud: CeilingArea = { id: 'c', x: 4, z: 3, width: 1.2, depth: 1, elevation: 0.3, thickness: 0.05 };
  it('toWire: a removed thickness goes as null (area and profile entry), a kept one as is', () => {
    const draft = listDraftFromRoom(room([cloud]));
    draft.ceiling[0] = { ...draft.ceiling[0]!, thickness: '' };
    const wire = toWire(parseLists(draft, floor), false, false, { thickAreaIds: new Set(['c']) });
    expect(wire.ceilingAreas[0]).toMatchObject({ id: 'c', thickness: null });
    const kept = toWire(parseLists(listDraftFromRoom(room([cloud])), floor), false, false, { thickAreaIds: new Set(['c']) });
    expect(kept.ceilingAreas[0]).toMatchObject({ id: 'c', thickness: 0.05 });
    const storedCove = frame([step(0, 0.2), step(0.5, 0.2), step(0.07, 0.2, 0.03)]);
    const d = listDraftFromRoom(room([], storedCove));
    d.frame = { ...d.frame!, lip: { ...d.frame!.lip!, on: false } };
    const w = toWire(parseLists(d, floor), true, true, { profile: storedCove.profile! });
    expect(w.ceilingFrame).toMatchObject({ profile: null });
    const custom = frame([step(0.3, 0.2), step(0.2, 0.3), step(0.3, 0.3), step(0.07, 0.3, 0.03)]);
    const dc = listDraftFromRoom(room([], custom));
    dc.frame = { ...dc.frame!, steps: dc.frame!.steps!.map((s, i) => (i === 3 ? { run: s.run, drop: s.drop } : s)) };
    const wc = toWire(parseLists(dc, floor), true, true, { profile: custom.profile! });
    expect((wc.ceilingFrame as CeilingFrame).profile![3]).toEqual({ run: 0.07, drop: 0.3, thickness: null });
  });

  it('wireShapes: 5 whenever a thickness is stored or saved, whatever the flags; never lower; the older markers unchanged', () => {
    const cove = frame([step(0, 0.2), step(0.5, 0.2), step(0.07, 0.2, 0.03)]);
    const salon = frame([step(0.4, 0.2), step(0.3, 0.2)]);
    expect(wireShapes(2, true, undefined, undefined)).toBe(2);
    expect(wireShapes(3, true, salon, salon)).toBe(4);
    expect(wireShapes(2, true, undefined, cove)).toBe(5);
    expect(wireShapes(2, true, cove, null)).toBe(5);
    expect(wireShapes(3, false, cove, undefined)).toBe(5);
    expect(wireShapes(2, false, undefined, undefined, { stored: [cloud], saved: [] })).toBe(5);
    expect(wireShapes(2, false, undefined, undefined, { stored: [], saved: [cloud] })).toBe(5);
    expect(wireShapes(2, false, undefined, undefined, { stored: [{ ...cloud, thickness: undefined }], saved: [] })).toBe(2);
  });
});

describe('issue routing and copy', () => {
  it('a slab issue without an area id is a frame issue; with one it belongs to its row; the keys carry the reason', () => {
    expect(isFrameIssue({ code: 'CEILING_SLAB_INVALID' })).toBe(true);
    expect(isFrameIssue({ code: 'CEILING_SLAB_INVALID', areaId: 'a' })).toBe(false);
    expect(frameIssueKey({ code: 'CEILING_SLAB_INVALID', reason: 'SLAB_NOT_LAST' })).toBe('editor.ceilingFrame.errors.CEILING_SLAB_INVALID.SLAB_NOT_LAST');
    expect(areaIssueKey('editor.ceilingArea', { code: 'CEILING_SLAB_INVALID', reason: 'SLAB_AT_WALL' })).toBe('editor.ceilingArea.errors.CEILING_SLAB_INVALID.SLAB_AT_WALL');
    expect(areaIssueKey('editor.ceilingArea', { code: 'CEILING_HEADROOM' })).toBe('editor.ceilingArea.errors.CEILING_HEADROOM');
  });

  const REASONS = ['THICKNESS_RANGE', 'SLAB_ON_SLOPE', 'SLAB_ON_RISER', 'SLAB_ON_RING', 'SLAB_ON_SPLIT', 'SLAB_AT_WALL', 'SLAB_OVERLAP', 'SLAB_NOT_LAST', 'SLAB_NEEDS_LEDGE'];
  const get = (tree: unknown, key: string) => key.split('.').reduce<unknown>((n, p) => (n as Record<string, unknown> | undefined)?.[p], tree);
  it('every reason has a TR and an EN text for the area and for the frame', () => {
    for (const loc of [tr, en])
      for (const area of ['editor.ceilingArea', 'editor.ceilingFrame'])
        for (const reason of REASONS) expect(get(loc, `${area}.errors.CEILING_SLAB_INVALID.${reason}`), `${area} ${reason}`).toEqual(expect.any(String));
  });

  it('TR and EN have the same new keys (lip, thickness column, cloud preset, recess-slab); the impact text exists', () => {
    const keys = (o: unknown, prefix = ''): string[] =>
      Object.entries(o as object).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
    for (const path of ['editor.ceilingFrame', 'editor.ceilingArea', 'editor.areaPreset', 'editor.recess']) {
      expect(keys(get(tr, path)).sort(), path).toEqual(keys(get(en, path)).sort());
    }
    for (const key of [
      'editor.ceilingFrame.profile.lip.label', 'editor.ceilingFrame.profile.lip.run', 'editor.ceilingFrame.profile.lip.thickness', 'editor.ceilingFrame.profile.lip.needsDrop',
      'editor.ceilingFrame.profile.lip.block.slope', 'editor.ceilingFrame.profile.lip.block.noLedge', 'editor.ceilingFrame.profile.lip.errors.lipSlope', 'editor.ceilingFrame.profile.lip.errors.lipDrop',
      'editor.ceilingFrame.profile.stepThickness', 'editor.ceilingArea.thickness', 'editor.areaPreset.CLOUD', 'editor.areaPreset.errors.CLOUD_AT_WALL', 'editor.areaPreset.shapes.ROUND',
      'editor.recess.ceiling.slab', 'editor.recess.reasons.slab', 'editor.roomHeight.reasonRecessSlab',
    ]) {
      expect(get(tr, key), `tr ${key}`).toEqual(expect.any(String));
      expect(get(en, key), `en ${key}`).toEqual(expect.any(String));
    }
  });
});

describe('a slab that gets a hole, a step line or a slope loses its thickness in the same step', () => {
  const cloud: CeilingArea = { id: 'c', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3, thickness: 0.05 };
  const wallToWall: CeilingArea = { id: 'w', x: 0, z: 0, width: 4, depth: 8, elevation: 0.3, thickness: 0.05 };
  const draftRoom = { floorPolygon: floor, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [] as CeilingArea[] };

  it('addHole: the new row has no thickness and says so once (the row below is untouched)', () => {
    const draft = listDraftFromRoom(room([cloud, { ...cloud, id: 'other', x: 6 }]));
    const result = addHole({ ...draftRoom, ceilingAreas: [cloud] } as never, 'ceiling', 'c');
    expect(result.ok).toBe(true);
    const next = replaceAreaRow(draft, 'ceiling', 'c', result.area as EditableArea);
    expect(next.ceiling[0]!.thickness).toBeUndefined();
    expect(next.ceiling[0]!.slabCleared).toBe(true);
    expect(next.ceiling[0]!.base).not.toHaveProperty('thickness');
    expect(next.ceiling[1]!.thickness).toBe('5');
    expect(next.ceiling[1]!.slabCleared).toBeUndefined();
    const wire = toWire(parseLists(next, floor), false, false, { thickAreaIds: new Set(['c', 'other']) });
    expect(wire.ceilingAreas[0]).toMatchObject({ id: 'c', thickness: null });
  });

  it('rect -> step line (and any area the engine hands back with a hole, line or slope) is cleaned by the draft too', () => {
    const draft = listDraftFromRoom(room([wallToWall]));
    const split = rectToSplit({ ...draftRoom, ceilingAreas: [wallToWall] } as never, wallToWall);
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    const next = replaceAreaRow(draft, 'ceiling', 'w', split.area);
    expect(next.ceiling[0]!.thickness).toBeUndefined();
    expect(next.ceiling[0]!.slabCleared).toBe(true);
    // a hand-made area that still carries a thickness with a hole is cleaned as well
    const ring = replaceAreaRow(draft, 'ceiling', 'w', { ...wallToWall, polygon: [[0, 0], [4, 0], [4, 8], [0, 8]], holes: [[[1, 1], [1, 2], [2, 2], [2, 1]]] } as EditableArea);
    expect(ring.ceiling[0]!.base).not.toHaveProperty('thickness');
    // an edit that never had a thickness sets no notice
    const plain = replaceAreaRow(listDraftFromRoom(room([{ ...wallToWall, thickness: undefined }])), 'ceiling', 'w', split.area);
    expect(plain.ceiling[0]!.slabCleared).toBeUndefined();
  });

  it('choosing a slope in the row clears the text and sets the notice; a later edit drops the notice; Dik keeps the thickness', () => {
    let draft = listDraftFromRoom(room([cloud]));
    draft = updateRow(draft, 'ceiling', 'c', { transition: { kind: 'NONE', runCm: '', storedRun: null } });
    expect(draft.ceiling[0]!.thickness).toBe('5');
    expect(draft.ceiling[0]!.slabCleared).toBeUndefined();
    draft = updateRow(draft, 'ceiling', 'c', { transition: { kind: 'CHAMFER', runCm: '10', storedRun: null } });
    expect(draft.ceiling[0]!.thickness).toBe('');
    expect(draft.ceiling[0]!.slabCleared).toBe(true);
    draft = updateRow(draft, 'ceiling', 'c', { elevation: '25' });
    expect(draft.ceiling[0]!.slabCleared).toBeUndefined();
  });
});

describe('an untouched stored lip under 15 cm still saves', () => {
  const shallow: CeilingFrame = frame([step(0, 0.12), step(0.5, 0.12), step(0.07, 0.12, 0.03)]);
  it('the unchanged row returns the stored frame; a changed lip or a new one needs 15 cm', () => {
    const row = frameRowFromFrame(shallow);
    expect(frameFromSection(row)).not.toBe('lipDrop');
    expect(parseFrameRow(row)).toBe(shallow);
    expect(parseFrameRow({ ...row, lip: { ...row.lip!, thickness: '2' } })).toBe('lipDrop');
    expect(parseFrameRow({ ...row, elevation: '13' })).toBe('lipDrop');
    expect(frameFromSection({ section: 'PLAIN', lip: LIP, width: '30', elevation: '12', transition: NO_TRANSITION })).toBe('lipDrop');
  });
});
