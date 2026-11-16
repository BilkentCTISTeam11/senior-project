// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { afterEach, describe, expect, it } from 'vitest';
import type { Mesh, Object3D, Scene } from 'three';
import { mountLiveScene, CEILING_ZONE, SKYLIGHT_ZONE, type LiveScene } from './liveScene.testkit';
import { renderSceneLint } from './renderSceneLint';
import { WINDOW_STYLES } from '../openings';
import { HandleDisc } from '../areaEdit/AreaEditHandles3D';
import type { SourceHandle } from '../areaEdit/handleSource';
import type { ReactElement } from 'react';

/** LV-8i: the sources that only mount in a particular state (a draft opening, a skylight, a ceiling zone, a finish change) on the same real tree. */
let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

const all = (scene: Scene, test: (o: Object3D) => boolean): Object3D[] => {
  const out: Object3D[] = [];
  scene.traverse((o) => test(o) && out.push(o));
  return out;
};
const materialOf = (mesh: Object3D) => (mesh as Mesh).material as { userData: Record<string, unknown> };

describe('LV-8i: tags at sources that mount on a state', () => {
  it('a draft opening: its hit box (with the opening it draws) and edges are excluded', async () => {
    live = await mountLiveScene({ draftOpeningId: 'window-1' });
    const boxes = all(live.scene, (o) => o.userData.render === 'exclude' && o.userData.renderReason === 'pick-box' && o.children.some((c) => c.type === 'LineSegments'));
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    expect(renderSceneLint(live.scene)).toEqual([]);
  });

  it('a skylight: the shaft and the glass are keep with their rest opacity; the sky card is excluded', async () => {
    live = await mountLiveScene({ designZones: [SKYLIGHT_ZONE] });
    const well = all(live.scene, (o) => o.name === 'shell-skylight-well')[0]!;
    const glass = all(live.scene, (o) => o.name === 'shell-skylight-glass')[0]!;
    expect(well.userData.render).toBe('keep');
    expect(glass.userData.render).toBe('keep');
    expect(materialOf(well).userData.renderRest).toEqual({ opacity: 1 });
    expect(materialOf(glass).userData.renderRest).toEqual({ opacity: 0.35 });
    expect(all(live.scene, (o) => o.name === 'skylight-sky-card')[0]!.userData).toMatchObject({ render: 'exclude', renderReason: 'sky-card' });
    expect(renderSceneLint(live.scene)).toEqual([]);
  });

  it('a ceiling finish zone is keep (its visibility follows the ceiling fade) and lint-clean once hidden', async () => {
    live = await mountLiveScene({ designZones: [CEILING_ZONE], camera: [2.5, 6, 3.8], frames: 80 });
    const zone = all(live.scene, (o) => o.name === 'design-ceiling-zone:cz-1')[0]!;
    expect(zone.userData.render).toBe('keep');
    expect(zone.visible).toBe(false);
    expect(renderSceneLint(live.scene).filter((v) => v.rule !== 'zero-opacity')).toEqual([]);
  });

  it('the platform and dropped ceiling surfaces are keep; the held-edge hint line is an excluded line', async () => {
    live = await mountLiveScene({ store: { placementHint: { kind: 'magnet', edge: { areaId: 'raised-1', ring: 0, index: 0 } } } });
    for (const name of ['shell-raised-wall-cap', 'shell-ceiling-dropped-top', 'shell-ceiling-dropped-riser', 'shell-ceiling-dropped-wall-cap'])
      for (const mesh of all(live.scene, (o) => o.name === name)) expect(mesh.userData.render, name).toBe('keep');
    expect(all(live.scene, (o) => o.name === 'shell-ceiling-dropped-top').length).toBeGreaterThan(0);
    const hint = all(live.scene, (o) => o.name === 'placement-hint-edge');
    expect(hint.length).toBeGreaterThan(0);
    for (const line of hint) expect(line.userData).toMatchObject({ render: 'exclude', renderReason: 'line' });
    expect(renderSceneLint(live.scene)).toEqual([]);
  });

  it('a finish change leaves the old surface and the old opening drawn for a moment: both are excluded', async () => {
    live = await mountLiveScene();
    await live.update((scene) => ({
      ...scene,
      floor: { ...scene.floor, key: 'floor/walnut' },
      openings: [{ openingId: 'window-1', style: WINDOW_STYLES[2] }],
    }));
    const leaving = all(live.scene, (o) => o.userData.renderReason === 'leaving');
    expect(leaving.some((o) => o.type === 'Mesh')).toBe(true);
    expect(leaving.some((o) => o.type === 'Group')).toBe(true);
    expect(renderSceneLint(live.scene)).toEqual([]);
  });
});


describe('LV-8i: sources checked as elements (no mount: flag-gated or drag-only)', () => {
  it('an area-edit handle disc (also the zone handles) is an excluded handle', () => {
    const handle = { key: 'h', role: 'point', point: [1, 2], elevation: 0 } as unknown as SourceHandle;
    const element = HandleDisc({ handle, onPress: () => {}, register: () => {} }) as ReactElement<{ userData: Record<string, unknown> }>;
    expect(element.props.userData).toMatchObject({ render: 'exclude', renderReason: 'handle' });
  });
});
