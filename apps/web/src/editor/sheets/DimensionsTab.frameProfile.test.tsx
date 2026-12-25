// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CeilingFrame, FrameStep } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useAreaHighlight } from '../areaHighlight.store';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';

vi.mock('../../api/client', async (original) => ({ ...await original<typeof ApiClient>(), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.cm !== undefined || o?.count !== undefined || o?.n !== undefined ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * LV-8d (8d-1c): the ceiling frame "Kesit" in the Ölçüler tab (list mode, flag VITE_FRAME_PROFILE), its read-only form without the
 * flag, and the payload it saves. The mocked `t` returns keys, so the assertions name keys.
 */
const floorPolygon: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]];
const step = (run: number, drop: number): FrameStep => ({ run, drop });
const SALON = [step(0.4, 0.2), step(0.3, 0.2)];
const DOUBLE = [step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)];
const CUSTOM3 = [step(0.3, 0.2), step(0.3, 0.3), step(0.3, 0.3)];
const withFrame = (ceilingFrame?: CeilingFrame): RoomView => ({
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 80, ceilingHeight: 2.7, updatedAt: '2026-11-14T00:00:00Z',
  document: { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...(ceilingFrame ? { ceilingFrame } : {}) },
});
const profileFrame = (profile: FrameStep[]): CeilingFrame => ({
  width: profile.reduce((s, e) => s + e.run, 0), elevation: Math.max(...profile.map((e) => e.drop)), profile,
});

let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: Element) => act(() => (el as HTMLElement).click());
const setValue = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const choose = (select: HTMLSelectElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
});
/** Makes the 10 m room wider. An unchanged room sends nothing (PRO-V2-14); with a new outline the areas go out, as stored. */
const widen = () => setValue([...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '1000')!, '1010');
const input = (id: string) => q(id)!.matches('input') ? (q(id) as HTMLInputElement) : q(id)!.querySelector<HTMLInputElement>('input')!;
const save = async () => { await flush(200); await click(q('room-save')!); await flush(); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as any;
const section = () => q('frame-section') as HTMLSelectElement;

function mount(room: RoomView) {
  vi.mocked(api).mockReset().mockResolvedValue(room);
  useEditorStore.setState({ roomId: room.id, room: room.document, dirty: false });
  qc = new QueryClient();
  qc.setQueryData(['room', room.id], room);
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>);
  });
}
beforeEach(() => {
  vi.stubEnv('VITE_AREA_LISTS', '1');
  vi.stubEnv('VITE_FRAME_PROFILE', '1');
  useAreaHighlight.getState().clear();
});
afterEach(() => { act(() => root.unmount()); qc.clear(); document.body.innerHTML = ''; vi.unstubAllEnvs(); });

describe('Kesit select and its fields (flag on)', () => {
  it('a plain frame opens as Düz çerçeve with today\'s fields; the select offers the four options', () => {
    mount(withFrame({ width: 0.4, elevation: 0.2 }));
    expect(section().value).toBe('PLAIN');
    expect([...section().options].map((o) => o.value)).toEqual(['PLAIN', 'SALON', 'DOUBLE', 'CUSTOM']);
    expect(q('area-frame-row')!.querySelectorAll('input[type="number"]').length).toBeGreaterThanOrEqual(2);
    expect(q('frame-salon')).toBeNull();
  });

  it('without a frame nothing is shown; Çerçeve adds a plain row with the 30 / 15 defaults and the select', async () => {
    mount(withFrame());
    expect(q('area-frame-row')).toBeNull();
    await click(q('area-add-frame')!);
    expect(section().value).toBe('PLAIN');
    expect(q('area-frame-row')!.querySelectorAll('input')[0]!.value).toBe('30');
  });

  it('Eğimli kenar + düz kenar: the 40 / 30 / 20 defaults save as [{0.4, 0.2}, {0.3, 0.2}] with shapes 4 and the derived width', async () => {
    mount(withFrame({ width: 0.4, elevation: 0.2 }));
    await choose(section(), 'SALON');
    expect([input('frame-salon-run').value, input('frame-salon-ledge').value, input('frame-salon-drop').value]).toEqual(['40', '30', '20']);
    expect(q('frame-salon-run')).not.toBeNull();
    await save();
    expect(body().shapes).toBe(4);
    expect(body().baseUpdatedAt).toBe('2026-11-14T00:00:00Z');
    expect(body().ceilingFrame).toEqual({ width: 0.7, elevation: 0.2, profile: SALON, transition: null });
  });

  it('Çift kademe: the 30 / 25 / 30 / 12 defaults save as the four-entry profile', async () => {
    mount(withFrame({ width: 0.4, elevation: 0.2 }));
    await choose(section(), 'DOUBLE');
    expect(['frame-double-w1', 'frame-double-d1', 'frame-double-w2', 'frame-double-d2'].map((id) => input(id).value)).toEqual(['30', '25', '30', '12']);
    await save();
    expect(body().ceilingFrame).toEqual({ width: 0.6, elevation: 0.25, profile: DOUBLE, transition: null });
    expect(body().shapes).toBe(4);
  });

  it('a stored salon / double tray opens as its option and an untouched row saves back the stored frame', async () => {
    for (const [profile, option] of [[SALON, 'SALON'], [DOUBLE, 'DOUBLE']] as const) {
      const stored = { ...profileFrame(profile), origin: { source: 'SCAN' as const } };
      mount(withFrame(stored));
      expect(section().value).toBe(option);
      await click(q('area-frame-row')!); // nothing edited in the row
      await widen();
      await flush(200);
      await click(q('room-save')!);
      await flush();
      // the row is unchanged: the dimensions-only save is unmarked and the frame goes back as stored
      const sent = vi.mocked(api).mock.calls.at(-1)?.[1]?.body as { shapes?: number; ceilingFrame?: unknown };
      expect(sent.shapes).toBeUndefined();
      expect(sent.ceilingFrame).toMatchObject({ profile });
      act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    }
  });

  it('a stored profile that matches no option opens as Özel with its steps; add and remove keep at most 8', async () => {
    mount(withFrame(profileFrame(CUSTOM3)));
    expect(section().value).toBe('CUSTOM');
    expect(qa('frame-step-0')).toHaveLength(0 + 1);
    expect(container.querySelectorAll('[data-testid^="frame-step-"][data-testid$="-run"]')).toHaveLength(3);
    expect(input('frame-step-1-drop').value).toBe('30');
    for (let i = 3; i < 8; i++) await click(q('frame-step-add')!);
    expect(container.querySelectorAll('[data-testid^="frame-step-"][data-testid$="-run"]')).toHaveLength(8);
    expect((q('frame-step-add') as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).toContain('editor.ceilingFrame.profile.maxSteps');
    await click(q('frame-step-7-remove')!);
    expect(container.querySelectorAll('[data-testid^="frame-step-"][data-testid$="-run"]')).toHaveLength(7);
    expect((q('frame-step-add') as HTMLButtonElement).disabled).toBe(false);
  });

  it('Özel from a plain frame starts from the tray the row shows; editing a step saves the typed profile', async () => {
    mount(withFrame({ width: 0.4, elevation: 0.2 }));
    await choose(section(), 'CUSTOM');
    expect([input('frame-step-0-run').value, input('frame-step-0-drop').value, input('frame-step-1-run').value, input('frame-step-1-drop').value]).toEqual(['0', '20', '40', '20']);
    await setValue(input('frame-step-1-run'), '50');
    await save();
    expect(body().ceilingFrame).toMatchObject({ width: 0.5, elevation: 0.2, profile: [step(0, 0.2), step(0.5, 0.2)] });
  });

  it('back to Düz çerçeve from a stored profile sends the plain frame with profile: null and shapes 4', async () => {
    mount(withFrame(profileFrame(SALON)));
    await choose(section(), 'PLAIN');
    await save();
    expect(body().shapes).toBe(4);
    expect(body().ceilingFrame).toEqual({ width: 0.7, elevation: 0.2, transition: null, profile: null });
  });

  it('a plain frame edited as before keeps today\'s payload (no profile key, no shapes 4)', async () => {
    mount(withFrame({ width: 0.4, elevation: 0.2 }));
    await setValue(q('area-frame-row')!.querySelectorAll('input')[1]!, '25');
    await save();
    expect(body().ceilingFrame).toEqual({ width: 0.4, elevation: 0.25, transition: null });
    expect(body().ceilingFrame).not.toHaveProperty('profile');
    expect(body().shapes).toBe(2);
  });
});

describe('errors of the Kesit, from the engine, in plain words', () => {
  const issue = async (steps: [string, string][]) => {
    mount(withFrame(profileFrame(CUSTOM3)));
    // replace the steps with the given texts
    while (qa('frame-step-0').length && container.querySelectorAll('[data-testid$="-remove"][data-testid^="frame-step-"]').length > 0) await click(q('frame-step-0-remove')!);
    for (let i = 0; i < steps.length; i++) {
      await click(q('frame-step-add')!);
      await setValue(input(`frame-step-${i}-run`), steps[i]![0]);
      await setValue(input(`frame-step-${i}-drop`), steps[i]![1]);
    }
    await flush(250);
    return [...container.querySelectorAll('[data-testid="area-frame-row"] [role="alert"]')].map((e) => [e.getAttribute('data-code'), e.getAttribute('data-reason'), e.textContent]);
  };
  const key = (reason: string) => `editor.ceilingFrame.errors.CEILING_FRAME_PROFILE_INVALID.${reason}`;
  it.each([
    ['EMPTY', []],
    ['RUN_RANGE', [['1', '20'], ['30', '20']]],
    ['NO_WIDTH', [['0', '20']]],
    ['NO_DROP', [['30', '1']]],
    ['DOUBLE_RISER', [['0', '20'], ['0', '40'], ['30', '40']]],
    ['ZERO_RISER', [['0', '20'], ['30', '20'], ['0', '21'], ['30', '21']]],
    ['TRAILING_RISER', [['30', '20'], ['0', '40']]],
    ['FLAT_AT_CEILING', [['30', '0'], ['30', '20']]],
    ['SLOPE_ANGLE', [['300', '5'], ['30', '5']]],
  ] as [string, [string, string][]][])('%s', async (reason, steps) => {
    const shown = await issue(steps);
    expect(shown, JSON.stringify(shown)).toEqual([['CEILING_FRAME_PROFILE_INVALID', reason, key(reason)]]);
  });

  it('a profile too wide for the room is CEILING_FRAME_TOO_WIDE with its ring reason', async () => {
    const shown = await issue([['0', '20'], ['450', '20']]);
    expect(shown).toEqual([['CEILING_FRAME_TOO_WIDE', 'NESTING', 'editor.ceilingFrame.errors.CEILING_FRAME_TOO_WIDE_RING.NESTING']]);
  });

  it('an empty text is the numbers error and blocks the save', async () => {
    mount(withFrame(profileFrame(CUSTOM3)));
    await setValue(input('frame-step-0-run'), '');
    await flush(250);
    expect(container.textContent).toContain('editor.ceilingFrame.profile.invalidNumbers');
    await save();
    expect(api).not.toHaveBeenCalled();
  });
});

describe('flag off: a stored profile is read-only and never sent', () => {
  it('list mode without VITE_FRAME_PROFILE: the row says so, has no select or fields, and a height-only save sends no ceilingFrame key', async () => {
    vi.stubEnv('VITE_FRAME_PROFILE', '');
    mount(withFrame(profileFrame(SALON)));
    expect(q('frame-profile-readonly')?.textContent).toBe('editor.ceilingFrame.readOnly');
    expect(q('frame-section')).toBeNull();
    expect(q('area-frame-row')!.querySelectorAll('input')).toHaveLength(0);
    expect(q('area-frame-remove')).toBeNull();
    await setValue(container.querySelector<HTMLInputElement>('input[min="200"]')!, '280');
    await save();
    expect(body().ceilingHeight).toBe(2.8);
    expect(body()).not.toHaveProperty('ceilingFrame');
    expect(body()).not.toHaveProperty('shapes');
  });

  it('the old single-area editor (lists flag off) shows the same line, offers no frame controls and sends no ceilingFrame key', async () => {
    vi.stubEnv('VITE_AREA_LISTS', '');
    mount(withFrame(profileFrame(SALON)));
    expect(q('area-frame-row')).toBeNull();
    expect(q('frame-profile-readonly')?.textContent).toBe('editor.ceilingFrame.readOnly');
    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
    await setValue(container.querySelector<HTMLInputElement>('input[min="200"]')!, '280');
    await save();
    expect(body().ceilingHeight).toBe(2.8);
    expect(body()).not.toHaveProperty('ceilingFrame');
  });

  it('the old editor with a plain frame is unchanged: the frame goes out as before and no line shows', async () => {
    vi.stubEnv('VITE_AREA_LISTS', '');
    mount(withFrame({ width: 0.4, elevation: 0.2 }));
    expect(q('frame-profile-readonly')).toBeNull();
    await widen();
    await save();
    expect(body().ceilingFrame).toEqual({ width: 0.4, elevation: 0.2, transition: null });
  });

  it('the flag on WITHOUT the list editor is read-only too (it needs VITE_AREA_LISTS)', () => {
    vi.stubEnv('VITE_AREA_LISTS', '');
    vi.stubEnv('VITE_FRAME_PROFILE', '1');
    mount(withFrame(profileFrame(SALON)));
    expect(q('frame-profile-readonly')).not.toBeNull();
    expect(q('frame-section')).toBeNull();
  });
});

describe('8d-1c review fixes', () => {
  const rowTitle = () => q('area-frame-row')!.querySelector('p')!.textContent;

  it('A1: a locked profile that no longer fits the outline shows the frame issue under the read-only line and blocks the save', async () => {
    vi.stubEnv('VITE_FRAME_PROFILE', '');
    mount(withFrame(profileFrame([step(0, 0.2), step(5, 0.2)]))); // 5 m inset in an 8 m wide room: no open centre
    await flush(250);
    expect(q('frame-profile-readonly')).not.toBeNull();
    const alerts = [...q('area-frame-row')!.querySelectorAll('[role="alert"]')];
    expect(alerts.map((a) => [a.getAttribute('data-code'), a.getAttribute('data-reason')])).toEqual([['CEILING_FRAME_TOO_WIDE', 'NESTING']]);
    expect(alerts[0]!.textContent).toBe('editor.ceilingFrame.errors.CEILING_FRAME_TOO_WIDE_RING.NESTING');
    await click(q('room-save')!);
    await flush();
    expect(api).not.toHaveBeenCalled();
  });

  it('A2: the row title shows the derived drop of the profile option (20 for Eğimli kenar, 25 for Çift kademe), not the plain 15', async () => {
    mount(withFrame());
    await click(q('area-add-frame')!);
    expect(rowTitle()).toContain('"cm":"15"');
    await choose(section(), 'SALON');
    expect(rowTitle()).toContain('"cm":"20"');
    await choose(section(), 'DOUBLE');
    expect(rowTitle()).toContain('"cm":"25"');
    await choose(section(), 'PLAIN');
    expect(rowTitle()).toContain('"cm":"15"');
  });

  it('A4: adding a step and removing a step are separate undo steps', async () => {
    mount(withFrame(profileFrame(CUSTOM3)));
    const count = () => container.querySelectorAll('[data-testid^="frame-step-"][data-testid$="-run"]').length;
    await click(q('frame-step-add')!);
    await click(q('frame-step-0-remove')!);
    expect(count()).toBe(3);
    await click(q('area-undo')!);
    expect(count()).toBe(4); // only the removal is undone
    await click(q('area-undo')!);
    expect(count()).toBe(3); // then the addition
  });

  it('A5: a profile option never carries a non-null transition, even from a sloped (CHAMFER) frame; going back restores the slope', async () => {
    mount(withFrame({ width: 0.5, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.25 } }));
    await choose(section(), 'SALON');
    await save();
    expect(body().ceilingFrame.transition).toBeNull();
    expect(body().ceilingFrame.profile).toEqual(SALON);
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withFrame({ width: 0.5, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.25 } }));
    await choose(section(), 'SALON');
    await choose(section(), 'PLAIN');
    await setValue(q('area-frame-row')!.querySelectorAll('input')[1]!, '25');
    await save();
    expect(body().ceilingFrame.transition).toEqual({ kind: 'CHAMFER', run: 0.25 }); // the hidden slope draft came back
  });

  it.each([['1'], ['']])('A6: a profile save marks shapes 4 with the ring rules %s (VITE_CEILING_HOLES)', async (holes) => {
    vi.stubEnv('VITE_CEILING_HOLES', holes);
    mount(withFrame({ width: 0.4, elevation: 0.2 }));
    await choose(section(), 'SALON');
    await save();
    expect(body().shapes).toBe(4);
    expect(body().ceilingFrame.profile).toEqual(SALON);
  });
});
