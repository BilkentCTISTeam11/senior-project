// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene } from '@keyif/scene-schema';
import { roomStairView } from '@keyif/scene-engine';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { zonesOf } from '../designZones/designZoneActions';
import { testHome } from '../homeStairsTestKit';
import { PERF_RUNS_ROOM } from '../three/cabinetTestKit';
import { LightLinesSection } from './LightLinesSection';
import { stairLightsOf } from './stairLightActions';

/** CV3-11-7: the "Basamak ışığı" row of the lights sheet, on the real Turkish copy. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const s = () => useEditorStore.getState();
const stairs = roomStairView(testHome({ params: { version: 1, type: 'STRAIGHT', origin: [1, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, wallSide: 'LEFT' } }), 'a').stairs.map((x) => x.light!);
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

const lights = () => stairLightsOf(zonesOf());
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());
const button = (text: string) => [...q('light-lines-stair')!.querySelectorAll('button')].find((b) => b.textContent === text);
const toggle = () => q('light-lines-stair')!.querySelector('[role="switch"]');

beforeEach(async () => {
  i18n = await testI18n('tr');
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  s().load({ designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'), products: [], designZonesEnabled: true, lightLinesEnabled: true });
  useEditorStore.setState({ lightStairs: stairs });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}><LightLinesSection /></I18nextProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('Basamak ışığı', () => {
  it('creates, edits and removes a step light, one undo step each', async () => {
    const before = s().past.length;
    await click(toggle());
    expect(lights()).toMatchObject([{ connectionId: 'c1', mode: 'NOSING', every: 1 }]);
    await click(button('Her 2 basamakta'));
    await click(button('Duvar spotu'));
    expect(lights()).toMatchObject([{ mode: 'WALL_SPOT', every: 2, side: 'LEFT' }]);
    expect(s().past.length).toBe(before + 3);
    await click(button('Sağ'));
    expect(q('light-lines-notice')!.dataset.code).toBe('STAIR_LIGHT_NO_WALL');
    expect(lights()[0]!.side).toBe('LEFT');
    expect(s().past.length).toBe(before + 3);
    await click(toggle());
    expect(lights()).toHaveLength(0);
    expect(s().past.length).toBe(before + 4);
  });

  it('warns about a light whose stair is gone and lets it be removed', async () => {
    await click(toggle());
    act(() => useEditorStore.setState({ lightStairs: [] }));
    expect(q('light-lines-stair-orphan')).not.toBeNull();
    expect(q('light-lines-notice')!.dataset.code).toBe('STAIR_LIGHT_STAIR_MISSING');
    await click(button('Hattı kaldır'));
    expect(lights()).toHaveLength(0);
    expect(q('light-lines-stair')).toBeNull();
  });
});
