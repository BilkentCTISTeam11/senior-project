// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, product, sceneOf, state } from '../recessTestKit';
import { lampGlowShownNow } from '../three/lampGlowGate';
import { bakeSignatureOfPayload, computeSceneBakeSignature, type DesignBakeRecord } from './bake.api';
import type * as BakeApi from './bake.api';
import { useBakeStore } from './bake.store';
import { useBakeInvalidation } from './useBakeInvalidation';

/**
 * S7-07d review should-fix 2: the bake signature is async (SHA-256), so a lamp switched on in a baked room would glow for the 1-3 frames
 * before the bake goes stale. A committed edit that changes the signature input closes the lamp-glow gate synchronously; it reopens only
 * when the resolved signature still matches the applied bake (or stays closed until `BakeLightmapLayer` removes the lightmap).
 * Review 2: a drag in a baked room holds the gate too (once per run); the gate follows the bound bake's identity (`appliedBakeId`), so
 * neither a second resolution before the layer's cleanup nor a rebind while the hash is pending can open it early.
 */
vi.mock('./bake.api', async (importOriginal) => {
  const actual = await importOriginal<typeof BakeApi>();
  return { ...actual, bakeSignatureOfPayload: vi.fn(actual.bakeSignatureOfPayload) };
});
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
/** What `BakeLightmapLayer` does: the active bake bound (with its id), or the lightmap removed when there is none. */
const followLayer = () => {
  const active = useBakeStore.getState().activeBake;
  useBakeStore.getState().setLightmapApplied(active !== null, active?.id ?? null);
};
/** The layer's effect re-running on a new `activeBake` object: cleanup (removed), then the rebind once loaded. */
const rebindLayer = () => {
  useBakeStore.getState().setLightmapApplied(false);
  followLayer();
};
const DEBOUNCE_WAIT_MS = 200;
const waitDebounce = () => act(async () => new Promise((resolve) => setTimeout(resolve, DEBOUNCE_WAIT_MS)));
const at = (x: number) => ({ ...state().scene!, items: [{ ...item, position: { x, y: 0, z: 2 } }] });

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
    // Stale: the hold has ended (resolved), the bake is gone but its lightmap is still bound until the layer's cleanup; the bound bake is
    // not the active one, so the gate stays closed meanwhile.
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(useBakeStore.getState().lightmapApplied).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    followLayer();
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

  it('a drag in a baked room holds the gate once at its start; ending back where it started reopens it', async () => {
    const hold = vi.spyOn(useBakeStore.getState(), 'holdSignature');
    useEditorStore.setState({ dragging: true, scene: at(2.5) });
    // Synchronously at the drag's first move: the lamps never glow over the old light pool while they move.
    expect(useBakeStore.getState().signaturePending).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    useEditorStore.setState({ scene: at(2.8) });
    useEditorStore.setState({ scene: at(3.1) });
    expect(hold).toHaveBeenCalledTimes(1);
    // The drag ends back at the start (the committed edit equals the pre-drag scene): the signature matches again and the gate reopens.
    useEditorStore.setState({ dragging: false, scene: at(2) });
    await settle();
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(useBakeStore.getState().activeBake?.id).toBe('b1');
    expect(lampGlowShownNow()).toBe(true);
    hold.mockRestore();
  });

  it('a resolution in flight when a drag starts never ends the drag hold', async () => {
    // A committed edit (same signature input) is still hashing when the drag starts ...
    useEditorStore.setState({ scene: { ...state().scene! } });
    useEditorStore.setState({ dragging: true, scene: at(3) });
    expect(useBakeStore.getState().signaturePending).toBe(true);
    // ... its (matching) resolution lands mid-drag, before the debounce: dropped, the gate stays closed while the lamp moves.
    await settle();
    expect(useBakeStore.getState().signaturePending).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    useEditorStore.setState({ dragging: false, scene: at(2) });
    await settle();
    expect(lampGlowShownNow()).toBe(true);
  });

  it('a drag that ends with no further change is settled by its debounced compute', async () => {
    useEditorStore.setState({ dragging: true, scene: at(3) });
    expect(useBakeStore.getState().signaturePending).toBe(true);
    // The drag flag drops without a new scene (no identity change): the pending debounced compute still settles the hold.
    useEditorStore.setState({ dragging: false });
    expect(useBakeStore.getState().signaturePending).toBe(true);
    await waitDebounce();
    await settle();
    expect(useBakeStore.getState().signaturePending).toBe(false);
    // Moved elsewhere: stale, and the gate stays closed until the layer has unbound the old lightmap.
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(lampGlowShownNow()).toBe(false);
  });

  it('a drag back to the start settles through the debounce and reopens the gate', async () => {
    useEditorStore.setState({ dragging: true, scene: at(3) });
    useEditorStore.setState({ scene: at(2) });
    expect(lampGlowShownNow()).toBe(false);
    useEditorStore.setState({ dragging: false });
    await waitDebounce();
    await settle();
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(lampGlowShownNow()).toBe(true);
  });

  it('a drag without an applied lightmap never holds', async () => {
    useBakeStore.getState().setLightmapApplied(false);
    useEditorStore.setState({ dragging: true, scene: at(3) });
    expect(useBakeStore.getState().signaturePending).toBe(false);
    useEditorStore.setState({ dragging: false });
    await waitDebounce();
    await settle();
  });

  it('race 1: a second resolution before the layer cleanup keeps the gate closed (stale, then another bake)', async () => {
    const lampOff = { ...state().scene!, lighting: { ...state().scene!.lighting, fixtures: [{ itemId: 'l1', on: false, intensity: 1 }] } };
    const b2 = bakeRecord('b2', await computeSceneBakeSignature(state().room!, lampOff));
    useBakeStore.getState().hydrate([...useBakeStore.getState().bakes, b2], { maxResolution: 2048, maxPerDesign: 3 });
    expect(useBakeStore.getState().activeBake?.id).toBe('b1');
    // Stale first (the lamp moved), with no layer cleanup in between ...
    useEditorStore.setState({ scene: at(3) });
    await settle();
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(lampGlowShownNow()).toBe(false);
    // ... then a second edit that resolves to nothing again: still closed (b1's lightmap is still bound).
    useEditorStore.setState({ scene: at(3.2) });
    await settle();
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(useBakeStore.getState().lightmapApplied).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    // ... and one that resolves to ANOTHER bake (b2) while b1 is bound: closed until the layer has rebound b2.
    useEditorStore.setState({ scene: { ...lampOff, items: [item] } });
    await settle();
    expect(useBakeStore.getState().activeBake?.id).toBe('b2');
    expect(useBakeStore.getState().appliedBakeId).toBe('b1');
    expect(lampGlowShownNow()).toBe(false);
    rebindLayer();
    expect(lampGlowShownNow()).toBe(true);
  });

  it('race 2: a rebind (hydrate) while the hash is pending keeps the hold until it resolves', async () => {
    state().setFixtureLight('l1', { on: false });
    expect(useBakeStore.getState().signaturePending).toBe(true);
    // Before the hash resolves: a refetch replaces the bake objects; the layer's effect unbinds and rebinds the (same id) bake.
    const refetched = useBakeStore.getState().bakes.map((bake) => ({ ...bake }));
    useBakeStore.getState().hydrate(refetched, { maxResolution: 2048, maxPerDesign: 3 });
    rebindLayer();
    expect(useBakeStore.getState().lightmapApplied).toBe(true);
    expect(useBakeStore.getState().signaturePending).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    await settle();
    // Resolved: the lamp switch made the bake stale; the gate stays closed.
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(lampGlowShownNow()).toBe(false);
  });

  it('a hash error through the hook releases the hold (the bake state stays as it was)', async () => {
    vi.mocked(bakeSignatureOfPayload).mockRejectedValueOnce(new Error('crypto.subtle unavailable'));
    state().setFixtureLight('l1', { on: false });
    expect(useBakeStore.getState().signaturePending).toBe(true);
    expect(lampGlowShownNow()).toBe(false);
    await settle();
    expect(bakeSignatureOfPayload).toHaveBeenCalled();
    expect(useBakeStore.getState().signaturePending).toBe(false);
    expect(useBakeStore.getState().activeBake?.id).toBe('b1');
    expect(lampGlowShownNow()).toBe(true);
  });

  it('unmounting the hook releases a pending hold', async () => {
    state().setFixtureLight('l1', { on: false });
    expect(useBakeStore.getState().signaturePending).toBe(true);
    await act(async () => root?.unmount());
    root = undefined;
    expect(useBakeStore.getState().signaturePending).toBe(false);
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
