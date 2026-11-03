// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID, defaultSpotLayout } from '@keyif/scene-engine';
import { DefaultSpotsControls, LowLightBanner, LowLightDot } from './defaultSpotsUi';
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
