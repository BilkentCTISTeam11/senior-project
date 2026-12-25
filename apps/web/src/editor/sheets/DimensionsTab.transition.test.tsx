// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';
import { allowsFull, chamferRunRangeCm, parseTransition, runBreaksLimits } from './ceilingTransitionDraft';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';

vi.mock('../../api/client', async (original) => ({
  ...await original<typeof ApiClient>(), api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const floorPolygon: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const split = { a: [4, 0] as [number, number], b: [0, 3] as [number, number], side: 1 as const };
const rectArea = { id: 'rect1', x: 1, z: 0.5, width: 2, depth: 1.5, elevation: 0.15 };
const stepArea = {
  id: 'step1', x: 0, z: 0, width: 4, depth: 3, elevation: 0.15,
  polygon: [[0, 0], [4, 0], [0, 3]] as [number, number][], split,
};
const base: RoomView = {
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 12, ceilingHeight: 2.7,
  updatedAt: '2026-11-02T00:00:00Z', document: {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  },
};
type Doc = RoomView['document'];
const withDoc = (patch: Partial<Doc>): RoomView => ({ ...base, document: { ...base.document, ...patch } });
const withRect = withDoc({ ceilingAreas: [rectArea] });
const withStep = withDoc({ ceilingAreas: [stepArea] });
const withFrame = withDoc({ ceilingFrame: { width: 0.3, elevation: 0.15 } });

let root: Root;
// Every tree a test mounts (several tests mount more than once); each one is unmounted in afterEach.
let mounted: { root: Root; container: HTMLDivElement }[] = [];
let container: HTMLDivElement;
let qc: QueryClient;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
const click = (text: string) => act(() => button(text).click());
const setValue = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const save = async () => { await click('editor.applyDimensions'); await flush(); };
type Sent = { ceilingAreas: Record<string, unknown>[]; ceilingFrame: Record<string, unknown> | null; ceilingHeight: number };
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as Sent;
const radio = (kind: string) => container.querySelector<HTMLInputElement>(`[data-testid="ceiling-transition"] input[value="${kind}"]`);
const choose = (kind: string) => act(() => radio(kind)!.click());
const runField = () => container.querySelector<HTMLInputElement>('[data-testid="ceiling-transition"] input[type="number"]')!;
const errorKey = () => container.querySelector('[data-testid="ceiling-transition-error"]')?.getAttribute('data-error') ?? null;
/** Makes the 4 m room wider: with a new outline the stored areas go out as they are (an unchanged room sends nothing, PRO-V2-14). */
const widen = () => setValue([...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '400')!, '410');
const heightInput = () => [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '270')!;

function mount(room: RoomView) {
  vi.mocked(api).mockReset().mockResolvedValue(room);
  useEditorStore.setState({ roomId: room.id, room: room.document, dirty: false });
  qc = new QueryClient();
  qc.setQueryData(['room', room.id], room);
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    mounted.push({ root, container });
    root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>);
  });
}
afterEach(() => {
  // An earlier tree of the same test would otherwise keep its 250 ms / 800 ms settle timers (and a late setState)
  // alive past the end of the file, where React's scheduler then finds the jsdom window gone.
  act(() => { for (const m of mounted) m.root.unmount(); });
  mounted = [];
  qc.clear();
  document.body.innerHTML = '';
});

describe('LV-5e-m2: the Geçiş control in the Ölçüler tab', () => {
  it('rectangle area: Dik is the default and sends transition: null; Eğimli sends the run; FULL is not offered', async () => {
    mount(withRect);
    expect(radio('NONE')!.checked).toBe(true);
    expect(radio('FULL')).toBeNull();
    await widen();
    await save();
    expect(body().ceilingAreas[0]).toHaveProperty('transition', null);

    mount(withRect);
    await choose('CHAMFER');
    expect(runField().value).toBe('15'); // 45 degrees by default
    expect(runField().getAttribute('data-angle')).toBe('45');
    expect(container.querySelector('[data-testid="ceiling-transition"] [id$="-hint"]')!.textContent).toContain('editor.ceilingTransition.angle');
    setValue(runField(), '20');
    await save();
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'CHAMFER', run: 0.2 });
  });

  it('step: Eğimli and Tamamen eğimli save; the full line shows the angle from the farthest point', async () => {
    mount(withStep);
    expect(radio('FULL')).not.toBeNull();
    await choose('CHAMFER');
    setValue(runField(), '30');
    await save();
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'CHAMFER', run: 0.3 });
    expect(body().ceilingAreas[0]!.split).toEqual(split);

    mount(withStep);
    await choose('FULL');
    // The triangle's farthest vertex from the line is 12 / 5 = 2.4 m away: atan(0.15 / 2.4) = 3.6 degrees.
    expect(container.querySelector('[data-testid="ceiling-transition-full"]')!.getAttribute('data-angle')).toBe('4');
    await save();
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'FULL' });
  });

  it('frame: Eğimli and Tamamen eğimli save on ceilingFrame, Dik sends null', async () => {
    mount(withFrame);
    await widen();
    await save();
    expect(body().ceilingFrame).toHaveProperty('transition', null);

    mount(withFrame);
    await choose('CHAMFER');
    setValue(runField(), '10');
    await save();
    expect(body().ceilingFrame!.transition).toEqual({ kind: 'CHAMFER', run: 0.1 });

    mount(withFrame);
    await choose('FULL');
    expect(container.querySelector('[data-testid="ceiling-transition-full"]')!.getAttribute('data-angle')).toBe('27');
    await save();
    expect(body().ceilingFrame!.transition).toEqual({ kind: 'FULL' });
  });

  it('shows a stored transition, and a wider room re-sends it unchanged, a run of 0.237 included', async () => {
    mount(withDoc({ ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0.237 } }] }));
    expect(radio('CHAMFER')!.checked).toBe(true);
    expect(runField().value).toBe('24');
    await widen();
    await save();
    expect(body()).not.toHaveProperty('ceilingHeight');
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'CHAMFER', run: 0.237 });

    // An untouched field sends the stored metres; once the text is edited the stored value is forgotten (30, then 24 is 0.24).
    mount(withDoc({ ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0.237 } }] }));
    setValue(runField(), '30');
    setValue(runField(), '24');
    await save();
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'CHAMFER', run: 0.24 });
    mount(withDoc({ ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0.237 } }] }));
    setValue(runField(), '25');
    await save();
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'CHAMFER', run: 0.25 });
  });

  it('keeps a stored FULL step and a stored frame slope through a height or width change', async () => {
    mount(withDoc({ ceilingAreas: [{ ...stepArea, transition: { kind: 'FULL' } }] }));
    expect(radio('FULL')!.checked).toBe(true);
    setValue(heightInput(), '280');
    await save();
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'FULL' });
    expect(body().ceilingAreas[0]!.split).toEqual(split);

    mount(withDoc({ ceilingFrame: { width: 0.3, elevation: 0.15, transition: { kind: 'CHAMFER', run: 0.123 } } }));
    expect(runField().value).toBe('12');
    await widen();
    await save();
    expect(body().ceilingFrame!.transition).toEqual({ kind: 'CHAMFER', run: 0.123 });
  });

  it('a stored free outline keeps its slope', async () => {
    const outline = [[1, 0.5], [3, 0.5], [3, 2], [1, 2]] as [number, number][];
    mount(withDoc({ ceilingAreas: [{ ...rectArea, polygon: outline, transition: { kind: 'CHAMFER', run: 0.2 } }] }));
    expect(radio('FULL')).toBeNull();
    await widen();
    await save();
    expect(body().ceilingAreas[0]!.transition).toEqual({ kind: 'CHAMFER', run: 0.2 });
  });

  it('mode switch keeps CHAMFER with its run and resets FULL where it is not allowed', async () => {
    mount(withDoc({ ceilingAreas: [{ ...stepArea, transition: { kind: 'CHAMFER', run: 0.2 } }] }));
    await click('editor.ceilingArea.modeFrame');
    expect(radio('CHAMFER')!.checked).toBe(true);
    expect(runField().value).toBe('20');
    await click('editor.ceilingArea.modeArea');
    expect(radio('CHAMFER')!.checked).toBe(true);
    expect(runField().value).toBe('20');

    mount(withDoc({ ceilingAreas: [{ ...stepArea, transition: { kind: 'FULL' } }] }));
    await click('editor.ceilingArea.modeFrame');
    expect(radio('FULL')!.checked).toBe(true); // frame allows FULL
    await click('editor.ceilingArea.modeArea');
    expect(radio('NONE')!.checked).toBe(true);
    expect(radio('FULL')).toBeNull();
  });

  it('removing the dropped ceiling removes it as before', async () => {
    mount(withDoc({ ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0.2 } }] }));
    await click('editor.ceilingArea.remove');
    await save();
    expect(body().ceilingAreas).toEqual([]);
  });

  it('the client precheck shows the angle-range text and blocks the save', async () => {
    mount(withRect);
    await choose('CHAMFER');
    setValue(runField(), '1000'); // a 15 cm drop allows at most about 171 cm
    expect(errorKey()).toBe('angleRange');
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBe('true');
    setValue(runField(), '1');
    expect(errorKey()).toBe('angleRange');
    setValue(runField(), '20');
    expect(errorKey()).toBeNull();
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBeNull();
  });

  it('frame: a run that is not narrower than the border says so, and the hinted maximum stays below the border', async () => {
    mount(withFrame);
    await choose('CHAMFER');
    expect(runField().max).toBe('29');
    setValue(runField(), '30');
    expect(errorKey()).toBe('frameNarrower');
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBe('true');
  });

  it('an empty run shows the run error in the field, not the generic invalid-numbers alert, and blocks the save', async () => {
    mount(withRect);
    await choose('CHAMFER');
    setValue(runField(), '');
    expect(errorKey()).toBe('run');
    expect(runField().getAttribute('aria-invalid')).toBe('true');
    expect(runField().getAttribute('aria-describedby')).toContain(container.querySelector('[data-testid="ceiling-transition-error"]')!.id);
    expect(container.textContent).not.toContain('editor.ceilingArea.invalidNumbers');
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBe('true');
    setValue(runField(), '-5');
    expect(errorKey()).toBe('run');
    setValue(runField(), '15');
    expect(errorKey()).toBeNull();
  });

  it('the angle check uses the exact angle: 5.01 degrees is inside the limit, 4.98 is not', () => {
    expect(runBreaksLimits(0.15, 1.71)).toBe(false);
    expect(runBreaksLimits(0.15, 1.72)).toBe(true);
    expect(runBreaksLimits(0.15, 0.015)).toBe(true); // shorter than 2 cm
  });

  it('a wall resize that leaves the stored slope without a valid frame blocks the save', async () => {
    mount(withDoc({ ceilingFrame: { width: 0.45, elevation: 0.15, transition: { kind: 'FULL' } } }));
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBeNull();
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    setValue(inputs.find((i) => i.value === '400')!, '100');
    setValue(inputs.find((i) => i.value === '300')!, '100');
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBe('true');
  });

  it('the 409 reload keeps showing the stored transition and re-sends it on retry', async () => {
    const stored = withDoc({ ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0.237 } }] });
    mount(stored);
    const changed = { ...stored, updatedAt: '2026-11-03T00:00:00Z' };
    vi.mocked(api).mockReset()
      .mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' }))
      .mockResolvedValue(changed);
    await widen();
    await save();
    expect(radio('CHAMFER')!.checked).toBe(true);
    expect(runField().value).toBe('24');
    await save();
    const last = vi.mocked(api).mock.calls.at(-1)![1]?.body as Sent;
    expect(last.ceilingAreas[0]!.transition).toEqual({ kind: 'CHAMFER', run: 0.237 });
  });

  it('a server FRAME CEILING_TRANSITION_INVALID (no areaId) is shown in frame mode', async () => {
    mount(withDoc({ ceilingFrame: { width: 0.3, elevation: 0.15, transition: { kind: 'FULL' } } }));
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'CEILING_AREA_INVALID', message: 'invalid',
      details: [{ code: 'CEILING_TRANSITION_INVALID', message: 'The slope does not fit this room shape.' }],
    }));
    await widen();
    await save();
    expect(errorKey()).toBe('full');
    expect(container.textContent).not.toContain('The slope does not fit');
    // Editing the field clears the server issue.
    await choose('NONE');
    expect(errorKey()).toBeNull();
  });

  it('a server area CEILING_TRANSITION_INVALID with areaId is shown in area mode and in step mode', async () => {
    for (const [room, id] of [[withDoc({ ceilingAreas: [{ ...rectArea, transition: { kind: 'CHAMFER', run: 0.1 } }] }), 'rect1'], [withDoc({ ceilingAreas: [{ ...stepArea, transition: { kind: 'FULL' } }] }), 'step1']] as const) {
      mount(room);
      vi.mocked(api).mockRejectedValueOnce(new ApiError({
        statusCode: 400, code: 'CEILING_AREA_INVALID', message: 'invalid',
        details: [{ code: 'CEILING_TRANSITION_INVALID', message: 'x', areaId: id }],
      }));
      await widen();
      await save();
      expect(errorKey()).toBe(id === 'rect1' ? 'chamfer' : 'full');
      act(() => root.unmount());
      document.body.innerHTML = '';
    }
  });

  it('a frame issue is not shown in area mode', async () => {
    mount(withRect);
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'CEILING_AREA_INVALID', message: 'invalid',
      details: [{ code: 'CEILING_TRANSITION_INVALID', message: 'x' }],
    }));
    await widen();
    await save();
    expect(api).toHaveBeenCalledTimes(1);
    expect(errorKey()).toBeNull();
  });
});

describe('LV-5e-m2: transition draft helpers and copy', () => {
  it('allowsFull only for step and frame; the run range follows the engine limits', () => {
    expect(allowsFull('area')).toBe(false);
    expect(allowsFull('step')).toBe(true);
    expect(allowsFull('frame')).toBe(true);
    expect(chamferRunRangeCm(0.15)).toEqual({ min: 2, max: 171 });
    expect(chamferRunRangeCm(0.15, 0.3)).toEqual({ min: 2, max: 29 });
    expect(chamferRunRangeCm(0.15, 0.02)).toBeNull();
    expect(parseTransition({ kind: 'CHAMFER', runCm: '', storedRun: null })).toBe('invalid');
  });

  it('every new key exists in both locale files', () => {
    const keys = (obj: unknown, prefix = ''): string[] =>
      Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
        typeof v === 'object' && v !== null ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]);
    const pick = (locale: { editor: Record<string, unknown> }) =>
      [...keys(locale.editor.ceilingTransition, 'editor.ceilingTransition.'), 'editor.ceilingStep.slopeHint' + (typeof (locale.editor.ceilingStep as Record<string, unknown>).slopeHint === 'string' ? '' : ':MISSING')];
    expect(pick(en as never).sort()).toEqual(pick(tr as never).sort());
    expect(pick(en as never).some((k) => k.endsWith(':MISSING'))).toBe(false);
    expect(pick(en as never)).toEqual(expect.arrayContaining([
      'editor.ceilingTransition.errors.angleRange', 'editor.ceilingTransition.errors.frameNarrower',
      'editor.ceilingTransition.errors.chamfer', 'editor.ceilingTransition.errors.full', 'editor.ceilingTransition.fullLine',
    ]));
  });
});
