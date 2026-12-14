// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, product, sceneOf, state } from '../recessTestKit';
import { lampGlowShownNow } from '../three/lampGlowGate';
import { computeSceneBakeSignature, type DesignBakeRecord } from './bake.api';
import { useBakeStore } from './bake.store';
import { useBakeInvalidation } from './useBakeInvalidation';

/**
 * S7-07d review should-fix 2: the bake signature is async (SHA-256), so a lamp switched on in a baked room would glow for the 1-3 frames
 * before the bake goes stale. A committed edit that changes the signature input closes the lamp-glow gate synchronously; it reopens only
 * when the resolved signature still matches the applied bake (or stays closed until `BakeLightmapLayer` removes the lightmap).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lamp = product('floor', { anchorType: 'FLOOR', fixtureType: 'FLOOR_LAMP', width: 0.3, depth: 0.3, height: 1.6 });
const item: PlacedItem = { id: 'l1', productId: 'floor', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
const bakeRecord = (id: string, sceneSignature: string): DesignBakeRecord => ({
  id,
  designId: 'd',
  designVersion: 1,
  sceneSignature,
  resolution: 1024,
  itemResolution: 0,
  manifest: { version: 1, day: { shellExposure: 1, itemsExposure: 1 }, night: { shellExposure: 1, itemsExposure: 1 }, shellCharts: [], itemCharts: [], samplesPerTexel: 32, durationMs: 1, nightHasLitFixtures: true },
  dayShellUrl: 'day.webp',
  dayItemsUrl: null,
  nightShellUrl: 'night.webp',
  nightItemsUrl: null,
  totalBytes: 1,
  createdAt: '2026-12-14T00:00:00.000Z',
});

function Probe() {
  useBakeInvalidation(true);
  return null;
}

let host: HTMLDivElement;
let root: Root | undefined;
/** Lets the async SHA-256 resolve (crypto.subtle in jsdom/node) and React flush. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};
/** What `BakeLightmapLayer` does: applied while an active bake is bound, removed when it goes. */
const followLayer = () => useBakeStore.getState().setLightmapApplied(useBakeStore.getState().activeBake !== null);

beforeEach(async () => {
  useBakeStore.getState().reset();
  loadScene(sceneOf([item]), [lamp]);
  const signature = await computeSceneBakeSignature(state().room!, state().scene!);
  useBakeStore.getState().hydrate([bakeRecord('b1', signature)], { maxResolution: 2048, maxPerDesign: 3 });
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(<Probe />));
  await settle();
  followLayer();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  useBakeStore.getState().reset();
});

describe('S7-07d: the lamp-glow gate and the async bake signature', () => {
  it('a lamp switch in a baked room closes the gate synchronously; it stays closed through the stale resolution until the lightmap goes', async () => {
    expect(useBakeStore.getState().activeBake?.id).toBe('b1');
    expect(lampGlowShownNow()).toBe(true);
    state().setFixtureLight('l1', { on: false });
    // Synchronously, before any signature resolved: no frame can show the old glow on the new state.
    expect(useBakeStore.getState().signaturePending).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    await settle();
    // Stale: the bake is gone but the lightmap is still bound until the layer's cleanup; the gate stays closed meanwhile.
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(useBakeStore.getState().lightmapApplied).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    followLayer();
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(lampGlowShownNow()).toBe(false);

    // Undo: the cached bake matches again; the gate opens once the lightmap is applied.
    state().undo();
    await settle();
    expect(useBakeStore.getState().activeBake?.id).toBe('b1');
    expect(useBakeStore.getState().signaturePending).toBe(false);
    followLayer();
    expect(lampGlowShownNow()).toBe(true);
  });

  it('an edit that leaves the signature input unchanged never closes the gate', async () => {
    useEditorStore.setState({ scene: { ...state().scene! } });
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(lampGlowShownNow()).toBe(true);
    await settle();
    expect(lampGlowShownNow()).toBe(true);
  });

  it('a transient (drag) change does not close it; the hold reopens at once when the signature resolves to the applied bake', async () => {
    useEditorStore.setState({ dragging: true, scene: { ...state().scene!, items: [{ ...item, position: { x: 2.5, y: 0, z: 2 } }] } });
    expect(useBakeStore.getState().signaturePending).toBe(false);
    useEditorStore.setState({ dragging: false });
    const applied = useBakeStore.getState().activeBake!;
    useBakeStore.getState().holdSignature();
    expect(lampGlowShownNow()).toBe(false);
    useBakeStore.getState().setCurrentSignature(applied.sceneSignature);
    expect(useBakeStore.getState().activeBake).toBe(applied);
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(lampGlowShownNow()).toBe(true);
  });

  it('a failed signature releases the hold; the store reset clears it', () => {
    useBakeStore.getState().holdSignature();
    useBakeStore.getState().releaseSignature();
    expect(lampGlowShownNow()).toBe(true);
    useBakeStore.getState().holdSignature();
    useBakeStore.getState().reset();
    expect(useBakeStore.getState().signaturePending).toBe(false);
  });
});
