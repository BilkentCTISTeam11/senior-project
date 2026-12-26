import { describe, expect, it } from 'vitest';
import type { RenderSceneReport } from './buildRenderScene';
import { MAX_ITEM_NOTES, renderNotes } from './renderNotes';

const report = (over: Partial<RenderSceneReport> = {}): RenderSceneReport =>
  ({ estimatedLights: 0, dark: false, unsupported: [], unknownExposureOpenings: [], ...over }) as RenderSceneReport;
const names = (itemId: string | undefined, fallback: string) => (itemId === 'sink-1' ? 'Lavabo X' : itemId === 'hob-1' ? 'Ocak Y' : fallback);

describe('render notes', () => {
  it('a clean report has no notes', () => {
    expect(renderNotes(report(), names)).toEqual([]);
  });

  it('says the light values are estimates only when a light was estimated', () => {
    expect(renderNotes(report({ estimatedLights: 2 }), names)).toEqual([{ key: 'render.notes.estimated' }]);
  });

  it('says no light is on only for a dark report', () => {
    expect(renderNotes(report({ dark: true }), names)).toEqual([{ key: 'render.notes.dark' }]);
  });

  it('names the products whose recess cut-out was not drawn, once each, by product name', () => {
    const notes = renderNotes(
      report({
        unsupported: [
          { kind: 'recess-cutout', itemId: 'sink-1', name: 'mesh-a', detail: '' },
          { kind: 'recess-cutout', itemId: 'sink-1', name: 'mesh-b', detail: '' },
          { kind: 'recess-cutout', itemId: 'hob-1', name: 'mesh-c', detail: '' },
        ],
      }),
      names,
    );
    expect(notes).toEqual([
      { key: 'render.notes.recess', values: { name: 'Lavabo X' } },
      { key: 'render.notes.recess', values: { name: 'Ocak Y' } },
    ]);
  });

  it('uses the object\'s own name when it is not a placed item, and a separate text for a model that did not load', () => {
    const notes = renderNotes(
      report({
        unsupported: [
          { kind: 'material', name: 'Toon wall', detail: '' },
          { kind: 'loading-placeholder', itemId: 'sink-1', name: 'box', detail: '' },
          { kind: 'failed-model', itemId: 'sink-1', name: 'box', detail: '' },
        ],
      }),
      names,
    );
    expect(notes).toEqual([
      { key: 'render.notes.unsupported', values: { name: 'Toon wall' } },
      { key: 'render.notes.loading', values: { name: 'Lavabo X' } },
      { key: 'render.notes.failedModel', values: { name: 'Lavabo X' } },
    ]);
  });

  it('caps the list and summarises the rest', () => {
    const unsupported = Array.from({ length: MAX_ITEM_NOTES + 3 }, (_, i) => ({ kind: 'material' as const, name: `m${i}`, detail: '' }));
    const notes = renderNotes(report({ unsupported }), names);
    expect(notes).toHaveLength(MAX_ITEM_NOTES + 1);
    expect(notes.at(-1)).toEqual({ key: 'render.notes.more', values: { count: 3 } });
  });

  it('says interior-door light was counted as daylight only when such an opening exists', () => {
    expect(renderNotes(report({ unknownExposureOpenings: ['door-1'] }), names)).toEqual([{ key: 'render.notes.interiorDoors' }]);
  });

  it('keeps a fixed order: estimate, dark, items, interior doors', () => {
    const notes = renderNotes(
      report({ estimatedLights: 1, dark: true, unsupported: [{ kind: 'recess-cutout', itemId: 'sink-1', name: 'x', detail: '' }], unknownExposureOpenings: ['d'] }),
      names,
    );
    expect(notes.map((n) => n.key)).toEqual(['render.notes.estimated', 'render.notes.dark', 'render.notes.recess', 'render.notes.interiorDoors']);
  });
});
