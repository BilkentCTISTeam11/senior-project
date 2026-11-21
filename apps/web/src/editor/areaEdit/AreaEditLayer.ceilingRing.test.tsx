// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type { CeilingArea } from '@keyif/scene-schema';
import { useAreaEdit } from '../areaEdit.store';
import { ceilingHolesEnabled } from '../sheets/areaListGate';
import { addHoleCommand } from './areaEditActions';
import { click, draftArea, history, mountPlan, roomWith, type Plan } from './areaEditTestKit';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));

/** LV-8b step 2 (web): "Orta açıklık ekle" on ceiling areas, behind the gate; the plan draws the ring even-odd and edits its hole vertices. */
const CEILING: CeilingArea = { id: 'c', x: 0.5, z: 0.5, width: 3, depth: 2, elevation: 0.3 };
let plan: Plan;
const sync = () => vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
beforeEach(() => {
  window.localStorage.clear();
  useAreaEdit.getState().setCeilingHoles(false);
  sync();
});
afterEach(() => {
  plan?.unmount();
  vi.unstubAllGlobals();
});

describe('ceilingHolesEnabled (the gate of "Orta açıklık ekle" for ceilings)', () => {
  it('is off by default, on by the build flag, by shapesSupported >= 3, or when the room already holds a ceiling ring', () => {
    const room = { raisedAreas: [], ceilingAreas: [CEILING] };
    expect(ceilingHolesEnabled(undefined, room, '')).toBe(false);
    expect(ceilingHolesEnabled({ shapesSupported: 2 }, room, '')).toBe(false);
    expect(ceilingHolesEnabled(undefined, room, '1')).toBe(true);
    expect(ceilingHolesEnabled({ shapesSupported: 3 }, room, '')).toBe(true);
    const ringed = { raisedAreas: [], ceilingAreas: [{ ...CEILING, polygon: [[0.5, 0.5], [3.5, 0.5], [3.5, 2.5], [0.5, 2.5]] as [number, number][], holes: [[[1, 1], [1, 2], [2, 2], [2, 1]] as [number, number][]] }] };
    expect(ceilingHolesEnabled(undefined, ringed, '')).toBe(true);
  });
});

describe('ceiling rings on the plan', () => {
  it('the add-hole button is hidden for a ceiling area while the gate is off and shown (and works) when it is on; the plan then draws the ring even-odd', () => {
    plan = mountPlan(roomWith([], [CEILING]));
    act(() => useAreaEdit.getState().select({ kind: 'ceiling', id: 'c' }));
    expect(plan.q('area-edit-add-hole')).toBeNull();
    act(() => useAreaEdit.getState().setCeilingHoles(true));
    const button = plan.q('area-edit-add-hole')!;
    expect(button).not.toBeNull();
    click(button);
    const made = draftArea('ceiling', 'c');
    expect(made.polygon).toHaveLength(4);
    expect(made.holes).toHaveLength(1);
    // the action leaves the selection as the raised ones do; select again: a ring takes up to 8 holes
    act(() => useAreaEdit.getState().select({ kind: 'ceiling', id: 'c' }));
    expect(plan.q('area-edit-add-hole')).not.toBeNull();
    // the parsed draft room is published by the kit's Publisher; the plan draws one path with two subpaths
    const path = plan.q('ceiling-area-ring');
    expect(path).not.toBeNull();
    expect(path!.getAttribute('fill-rule')).toBe('evenodd');
    expect((path!.getAttribute('d') ?? '').match(/M/g)).toHaveLength(2);
  });

  it('addHoleCommand itself refuses a ceiling area while the gate is off', () => {
    plan = mountPlan(roomWith([], [CEILING]));
    act(() => useAreaEdit.getState().select({ kind: 'ceiling', id: 'c' }));
    expect(addHoleCommand()).toBe(false);
    expect(draftArea('ceiling', 'c').holes).toBeUndefined();
    act(() => useAreaEdit.getState().setCeilingHoles(true));
    expect(addHoleCommand()).toBe(true);
  });

  it('hole vertices of a ceiling ring have their own handles and move through the existing layer', () => {
    const ring: CeilingArea = { ...CEILING, polygon: [[0.5, 0.5], [3.5, 0.5], [3.5, 2.5], [0.5, 2.5]], holes: [[[1.5, 1], [1.5, 2], [2.5, 2], [2.5, 1]]] };
    plan = mountPlan(roomWith([], [ring]));
    act(() => useAreaEdit.getState().select({ kind: 'ceiling', id: 'c' }));
    const handles = plan.container.querySelectorAll('[data-handle]');
    expect([...handles].map((h) => h.getAttribute('data-handle'))).toEqual(expect.arrayContaining(['vertex:o:0', 'vertex:0:0', 'new:0:0']));
    expect(history().draft.ceiling[0]!.base.holes).toHaveLength(1);
  });
});
