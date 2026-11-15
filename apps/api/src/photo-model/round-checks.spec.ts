import { assembleCheckTable } from '@keyif/photo-model';
import { blueprintFromDraft, BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE } from '@keyif/scene-engine/blueprint';
import { describe, expect, it } from 'vitest';
import { roundChangeRows, withCheckRows } from './round-checks';
import { hasScoreKey } from './run-state';

/**
 * OC-10a, plan rule 19 (part 4's measurement: a correction round dropped three rails and every check passed). The chair's
 * two drafts are the owner's data and are not in the repository, so the fixtures are built here: the engine's example
 * wardrobe with a frame of four legs and three rails added, as the "before" of a round.
 */
type Draft = Record<string, unknown> & { boxes: Record<string, unknown>[]; cylinders: Record<string, unknown>[]; materials: Record<string, unknown>[] };
const clone = <T>(value: T): T => structuredClone(value);

const bar = (id: string, from: [number, number, number], to: [number, number, number]) => ({
  id, role: 'frame', section: 'round', from: { x: from[0], y: from[1], z: from[2] }, to: { x: to[0], y: to[1], z: to[2] }, radiusFrom: 8, radiusTo: 8, material: 'handle', mirror: 'none',
  repeat: { count: 1, step: { x: 0, y: 0, z: 0 } },
});
/** The "before": the example with a frame under it (four legs, three rails). */
function before(): Draft {
  const draft = clone(BLUEPRINT_EXAMPLE_DRAFT) as unknown as Draft;
  draft.cylinders = [
    ...(draft.cylinders ?? []),
    bar('leg-fl', [40, 0, 520], [40, 80, 520]), bar('leg-fr', [1460, 0, 520], [1460, 80, 520]), bar('leg-bl', [40, 0, 40], [40, 80, 40]), bar('leg-br', [1460, 0, 40], [1460, 80, 40]),
    bar('rail-front', [40, 40, 520], [1460, 40, 520]), bar('rail-back', [40, 40, 40], [1460, 40, 40]), bar('rail-left', [40, 40, 40], [40, 40, 520]),
  ];
  return draft;
}
const rowsOf = (rows: ReturnType<typeof roundChangeRows>) => Object.fromEntries(rows.map((row) => [row.code, row]));

describe('roundChangeRows', () => {
  it('the fixtures are drafts the engine reads', () => {
    expect(blueprintFromDraft(before(), BLUEPRINT_EXAMPLE_SIZE).blueprint).not.toBeNull();
  });

  it('a round that changes nothing: both rows are there, at OK', () => {
    const rows = roundChangeRows({ previous: before(), next: before(), layer: 'SURFACE' });
    expect(rows.map((row) => [row.code, row.level, row.layer, row.question, row.reshoot])).toEqual([
      ['PARTS_REMOVED', 'OK', 'structure', false, false], ['CHANGED_OUTSIDE_LAYER', 'OK', 'structure', false, false],
    ]);
    expect(rowsOf(rows).PARTS_REMOVED!.detail).toMatchObject({ count: 0, parts: [] });
  });

  it('the measured fault: a SURFACE round that also drops three rails is a FAIL, with the rails by id', () => {
    const next = before();
    next.materials[0] = { ...next.materials[0]!, color: '#c8b8a0' };
    next.cylinders = next.cylinders.filter((part) => !String(part.id).startsWith('rail-'));
    const rows = rowsOf(roundChangeRows({ previous: before(), next, layer: 'SURFACE' }));
    expect(rows.PARTS_REMOVED).toMatchObject({ level: 'FAIL', independent: 'yes', detail: { count: 3, parts: ['rail-front', 'rail-back', 'rail-left'], lists: ['cylinders'] } });
    // The colour is the round's own layer; the three removals are not.
    expect(rows.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'FAIL', detail: { roundLayer: 'SURFACE', count: 3, parts: ['rail-front', 'rail-back', 'rail-left'], layers: ['structure'] } });
    expect((rows.CHANGED_OUTSIDE_LAYER!.detail.fields as string[])).toEqual(['cylinders[rail-front]', 'cylinders[rail-back]', 'cylinders[rail-left]']);
  });

  it('a SURFACE round that only changes colours and materials passes both', () => {
    const next = before();
    next.materials[0] = { ...next.materials[0]!, color: '#c8b8a0' };
    next.boxes[0] = { ...next.boxes[0]!, material: 'body' };
    const rows = rowsOf(roundChangeRows({ previous: before(), next, layer: 'SURFACE' }));
    expect(rows.PARTS_REMOVED!.level).toBe('OK');
    expect(rows.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'OK', detail: { count: 0, changed: 2 } });
  });

  it('a PARTS round: moving and adding parts is its layer; a removed part still fails (a removal is never silent); a changed colour is outside', () => {
    const next = before();
    const shelf = next.boxes.find((part) => part.role !== 'leg' && part.role !== 'frame')!;
    next.boxes = next.boxes.filter((part) => part !== shelf);
    next.boxes.push({ ...shelf, id: 'shelf-extra' });
    next.boxes[0] = { ...next.boxes[0]!, max: { x: 1500, y: 100, z: 560 } };
    const moved = rowsOf(roundChangeRows({ previous: before(), next, layer: 'PARTS' }));
    expect(moved.PARTS_REMOVED).toMatchObject({ level: 'FAIL', detail: { count: 1, parts: [shelf.id] } });
    expect(moved.CHANGED_OUTSIDE_LAYER!.level).toBe('OK');
    next.materials[1] = { ...next.materials[1]!, color: '#000000' };
    const recoloured = rowsOf(roundChangeRows({ previous: before(), next, layer: 'PARTS' }));
    expect(recoloured.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'FAIL', detail: { count: 1, layers: ['materials'], parts: [] } });
  });

  it('part 9: a PARTS round that changes the frame (metal legs and bars) changed outside its layer: a FAIL to confirm, nothing reverted', () => {
    const next = before();
    next.cylinders = next.cylinders.filter((part) => part.id !== 'rail-left');
    next.cylinders.push(bar('rail-right', [1460, 40, 40], [1460, 40, 520]));
    next.cylinders = next.cylinders.map((part) => (part.id === 'leg-fl' ? { ...part, to: { x: 40, y: 120, z: 520 } } : part));
    const rows = rowsOf(roundChangeRows({ previous: before(), next, layer: 'PARTS' }));
    expect(rows.PARTS_REMOVED).toMatchObject({ level: 'FAIL', detail: { parts: ['rail-left'] } });
    expect(rows.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'FAIL', detail: { roundLayer: 'PARTS', layers: ['frame'], added: ['rail-right'] } });
    expect(rows.CHANGED_OUTSIDE_LAYER!.detail.parts).toEqual(expect.arrayContaining(['rail-left', 'rail-right', 'leg-fl']));
    // The rows say what changed; the draft they were made from is the one the version keeps.
    expect(next.cylinders.some((part) => part.id === 'rail-right')).toBe(true);
    // A SURFACE round that moves a leg changed geometry outside its layer as well.
    const surface = rowsOf(roundChangeRows({ previous: before(), next, layer: 'SURFACE' }));
    expect(surface.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'FAIL', detail: { roundLayer: 'SURFACE', layers: ['structure'] } });
  });

  it('a part that appeared outside the round\'s layer is listed as added', () => {
    const next = before();
    next.boxes.push({ ...next.boxes[0]!, id: 'shelf-new' });
    const rows = rowsOf(roundChangeRows({ previous: before(), next, layer: 'SURFACE' }));
    expect(rows.PARTS_REMOVED!.level).toBe('OK');
    expect(rows.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'FAIL', detail: { added: ['shelf-new'], parts: ['shelf-new'] } });
  });

  it('a FRAME round: the frame\'s own parts are replaced by design; anything else that goes or changes is a FAIL', () => {
    const frame = ['leg-fl', 'leg-fr', 'leg-bl', 'leg-br', 'rail-front', 'rail-back', 'rail-left', 'bar-1', 'bar-2'];
    const next = before();
    next.cylinders = [bar('bar-1', [40, 0, 40], [40, 80, 520]), bar('bar-2', [1460, 0, 40], [1460, 80, 520])];
    const clean = rowsOf(roundChangeRows({ previous: before(), next, layer: 'FRAME', replacedParts: frame }));
    expect(clean.PARTS_REMOVED!.level).toBe('OK');
    expect(clean.CHANGED_OUTSIDE_LAYER!.level).toBe('OK');
    // Without the list of the frame's parts nothing is taken on trust.
    expect(rowsOf(roundChangeRows({ previous: before(), next, layer: 'FRAME' })).PARTS_REMOVED).toMatchObject({ level: 'FAIL', detail: { count: 7 } });
    // The frame round also lost the plinth: that is not the frame's.
    next.boxes = next.boxes.filter((part) => part.id !== 'plinth');
    const lost = rowsOf(roundChangeRows({ previous: before(), next, layer: 'FRAME', replacedParts: frame }));
    expect(lost.PARTS_REMOVED).toMatchObject({ level: 'FAIL', detail: { parts: ['plinth'] } });
    expect(lost.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'FAIL', detail: { parts: ['plinth'] } });
    // `replacedParts` is read for a FRAME round only.
    expect(rowsOf(roundChangeRows({ previous: before(), next, layer: 'SURFACE', replacedParts: frame })).PARTS_REMOVED!.detail.count).toBe(8);
  });

  it('a round without a layer (answers, added photos) may change anything, but a removed part is still a FAIL', () => {
    const next = before();
    next.materials[0] = { ...next.materials[0]!, color: '#c8b8a0' };
    next.cylinders = next.cylinders.filter((part) => part.id !== 'leg-br');
    const rows = rowsOf(roundChangeRows({ previous: before(), next, layer: null }));
    expect(rows.PARTS_REMOVED).toMatchObject({ level: 'FAIL', detail: { parts: ['leg-br'] } });
    expect(rows.CHANGED_OUTSIDE_LAYER).toMatchObject({ level: 'OK', detail: { roundLayer: null, count: 0, changed: 2 } });
  });

  it('the summary, the model\'s questions and lengths within a millimetre are not changes; a removed material is not a removed part', () => {
    const next = before();
    Object.assign(next, { summary: 'Another sentence.', uncertain: ['Başka bir soru?'], questions: [{ kind: 'YES_NO', subject: 'OTHER', part: '', text: 'Soru?', options: [], photo: null }] });
    next.cylinders[0] = { ...next.cylinders[0]!, to: { x: 40.4, y: 80, z: 520 } };
    expect(roundChangeRows({ previous: before(), next, layer: 'SURFACE' }).map((row) => row.level)).toEqual(['OK', 'OK']);
    next.materials = next.materials.slice(0, -1);
    const rows = rowsOf(roundChangeRows({ previous: before(), next, layer: 'PARTS' }));
    expect(rows.PARTS_REMOVED!.level).toBe('OK');
    expect(rows.CHANGED_OUTSIDE_LAYER!.level).toBe('FAIL');
  });

  it('rows carry ids and paths only: no sentence, no score key; drafts that are not objects give rows, not an error', () => {
    const next = before();
    next.cylinders = [];
    const rows = roundChangeRows({ previous: before(), next, layer: 'SURFACE' });
    expect(hasScoreKey(rows)).toBe(false);
    expect(JSON.stringify(rows)).not.toMatch(/wardrobe|Three-door/i);
    expect(roundChangeRows({ previous: null, next: 'text', layer: 'PARTS' }).map((row) => row.level)).toEqual(['OK', 'OK']);
  });
});

describe('withCheckRows', () => {
  const table = assembleCheckTable({
    size: { outcome: 'UNCHECKED', comparison: null }, builderIssues: [], intersect: null, floats: null, connections: null,
    frame: { outcome: 'NO_FRAME', reason: null, blockedBy: [], feet: null }, detail: null, colours: [], swatches: [], patterns: [], validation: [],
  });

  it('adds the rows behind the table\'s own and makes the band and the counts again by the table\'s rule', () => {
    expect(table.band).toBe('GOOD');
    const next = before();
    next.cylinders = [];
    const failed = withCheckRows(table, roundChangeRows({ previous: before(), next, layer: 'SURFACE' }));
    expect(failed.rows.slice(0, table.rows.length)).toEqual(table.rows);
    expect(failed.rows.slice(-2).map((row) => row.code)).toEqual(['PARTS_REMOVED', 'CHANGED_OUTSIDE_LAYER']);
    expect(failed.band).toBe('NEEDS_WORK');
    expect(failed.counts.FAIL).toBe(table.counts.FAIL + 2);
    expect(failed.uncheckedLayers).toEqual(table.uncheckedLayers);
    const passed = withCheckRows(table, roundChangeRows({ previous: before(), next: before(), layer: 'SURFACE' }));
    expect(passed.band).toBe('GOOD');
    expect(passed.counts.OK).toBe(table.counts.OK + 2);
    expect(withCheckRows(table, [])).toBe(table);
  });
});
