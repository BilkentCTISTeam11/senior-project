// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID, defaultSpotLayout } from '@keyif/scene-engine';
import {
  CapturedLightsControls,
  DefaultSpotsControls,
  LowLightBanner,
  LowLightDot,
  selectLowLight,
} from './defaultSpotsUi';
import { loadScene, product, room, sceneOf, state } from './recessTestKit';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const spot = product(DEFAULT_SPOT_PRODUCT_ID, {
  anchorType: 'CEILING',
  fixtureType: 'SPOT',
  width: 0.1,
  depth: 0.1,
  height: 0.035,
});
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  await act(async () => {
    root.render(
      <>
        <LowLightBanner />
        <LowLightDot />
        <DefaultSpotsControls />
      </>,
    );
  });
};
const q = (id: string) => element.querySelector(`[data-testid="${id}"]`);

beforeEach(() => {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  loadScene(sceneOf([]), []);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

it('warns (banner + dot) on an unlit design and hides the default-spot controls', async () => {
  await render();
  expect(q('low-light-warning')?.textContent).toContain('editor.lowLight {"lux":0,"min":150}');
  expect(q('low-light-dot')).not.toBeNull();
  expect(q('default-spots')).toBeNull();
});

it('default spots light the room; the switch turns the warning on and off; the shortcut removes them', async () => {
  state().addDefaultSpots(spot, defaultSpotLayout(room).points);
  await render();
  expect(q('low-light-warning')).toBeNull();
  expect(q('low-light-dot')).toBeNull();
  const toggle = element.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  await act(async () => toggle.click());
  expect(state().scene!.lighting.defaultSpotsOn).toBe(false);
  expect(q('low-light-warning')).not.toBeNull();
  await act(async () => element.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(q('low-light-warning')).toBeNull();
  const remove = [...element.querySelectorAll('button')].find(
    (b) => b.textContent === 'editor.defaultSpotsRemove',
  )!;
  await act(async () => remove.click());
  expect(state().scene!.items).toHaveLength(0);
  expect(q('default-spots')).toBeNull();
  expect(q('low-light-warning')).not.toBeNull();
});

it('warns in every lighting preset (daylight never counts)', async () => {
  for (const preset of ['DAYLIGHT', 'WARM_EVENING', 'COOL_WHITE', 'DIM'] as const) {
    loadScene({ ...sceneOf([]), lighting: { preset, fixtureItemId: null } }, []);
    await render();
    expect(q('low-light-warning'), preset).not.toBeNull();
  }
});

it('owner O4: daylight through windows counts in day presets, not at night; the day warning says what is left after dark', async () => {
  const windowed = {
    ...room,
    openings: [
      {
        id: 'w',
        wallIndex: 0,
        type: 'WINDOW' as const,
        width: 3,
        height: 1.5,
        sillHeight: 0.9,
        offset: 1,
        swing: 'NONE' as const,
      },
    ],
  };
  // 4.5 m² of glazing on 36 m²: 10000 × 0.1 × 0.125 = 125 lx in DAYLIGHT (still low, with the no-sun hint).
  loadScene(
    { ...sceneOf([]), lighting: { preset: 'DAYLIGHT', fixtureItemId: null } },
    [],
    windowed,
  );
  await render();
  expect(q('low-light-warning')?.textContent).toContain('editor.lowLight {"lux":125,"min":150}');
  expect(q('low-light-warning')?.textContent).toContain('editor.lowLightNoSun {"lux":0}');
  // Twice the glazing: 250 lx by day, no warning; the night switch removes the daylight and the warning returns.
  loadScene({ ...sceneOf([]), lighting: { preset: 'DAYLIGHT', fixtureItemId: null } }, [], {
    ...windowed,
    openings: [...windowed.openings, { ...windowed.openings[0]!, id: 'w2', wallIndex: 2 }],
  });
  await render();
  expect(q('low-light-warning')).toBeNull();
  state().setExteriorLight({ mode: 'MOON', intensity: 0.1, colorTemp: 6500 }, { transient: false });
  await render();
  expect(q('low-light-warning')?.textContent).toContain('editor.lowLight {"lux":0,"min":150}');
  expect(q('low-light-warning')?.textContent).not.toContain('lowLightNoSun');
});

it('the banner is a note; only a hidden status line announces appear/clear; the selector ignores moves', async () => {
  await render();
  expect(q('low-light-warning')?.getAttribute('role')).toBe('note');
  expect(element.querySelector('[role="status"]')?.textContent).toBe('editor.lowLightAnnounce');
  state().addDefaultSpots(spot, defaultSpotLayout(room).points);
  await render();
  expect(element.querySelector('[role="status"]')?.textContent).toBe('');
  const before = selectLowLight(state());
  const [first] = state().scene!.items;
  state().moveItem(first!.id, { ...first!.position, x: first!.position.x + 0.1 });
  expect(selectLowLight(state())).toBe(before);
});

it('shows the scanned-lights switch only when the design has scanned lights, and it never touches the default spots', async () => {
  const lamp = (id: string, category: string) => ({
    id, category, width: 0.5, depth: 0.5, height: 0.5, position: { x: 3, y: 2, z: 3 },
    rotationY: 0, visible: true, userCorrected: false,
  });
  loadScene(sceneOf([]), [], { ...room, capturedObjects: [lamp('c1', 'lighting.chandelier'), lamp('s', 'seating.sofa')] });
  await act(async () => {
    root.render(<CapturedLightsControls />);
  });
  expect(q('captured-lights')?.textContent).toContain('editor.capturedLightsCount {"count":1}');
  const toggle = q('captured-lights')!.querySelector('button[role="switch"]') as HTMLButtonElement;
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  await act(async () => toggle.click());
  expect(state().scene!.lighting.capturedLightsOn).toBe(false);
  expect(state().scene!.lighting.defaultSpotsOn).toBeUndefined();
  await act(async () => toggle.click());
  expect(state().scene!.lighting).not.toHaveProperty('capturedLightsOn');
  state().setCapturedLightOn('c1', false);
  expect(state().scene!.lighting.fixtures).toEqual([{ itemId: 'cap:c1', on: false, intensity: 1 }]);
  state().setDefaultSpotsOn(false);
  expect(state().scene!.lighting.fixtures).toHaveLength(1);
  loadScene(sceneOf([]), []);
  await act(async () => {
    root.render(<CapturedLightsControls />);
  });
  expect(q('captured-lights')).toBeNull();
});
