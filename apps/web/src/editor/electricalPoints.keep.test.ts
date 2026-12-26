import { beforeEach, describe, expect, it } from 'vitest';
import type { Electrical } from '@keyif/scene-schema';
import { ALL_SELECTED } from './ai/ai.types';
import { fixture, productsById, proposalOf } from './ai/aiTestKit';
import { mergeAiProposal } from './ai/mergeProposal';
import { missingSceneCapabilities, SUPPORTED_SCENE_CAPABILITIES } from './editor.api';
import { counter, hostItem, loadScene, sceneOf, state } from './recessTestKit';

/** PRO-V2-12 PR 1: nothing here shows electrical points yet, but a design that has some must open editable and keep them through the work of others. */
const electrical: Electrical = {
  points: [{ id: 'p1', kind: 'SWITCH', on: { wallId: 'gone' }, along: 1.205, height: 1.1 }, { id: 'p2', kind: 'FLOOR_BOX_2031', on: { structureId: 's', side: 'B' }, along: 9, height: 0 }],
  controls: [{ id: 'c1', switches: ['p1'], lights: ['item:host', 'later:1'] }],
  notLights: ['item:shelf'],
};
const scene = () => ({ ...sceneOf([hostItem()]), electrical });

describe('a design with electrical points in this editor', () => {
  beforeEach(() => loadScene(scene(), [counter()]));

  it('opens editable: nothing it needs is missing here', () => {
    expect(SUPPORTED_SCENE_CAPABILITIES).toContain('electrical-points-v1');
    expect(missingSceneCapabilities(scene())).toEqual([]);
  });

  it('keeps points and links when their light is deleted, and through undo and redo', () => {
    expect(state().scene?.electrical).toEqual(electrical);
    state().removeItem('host');
    expect(state().scene?.items).toEqual([]);
    expect(state().scene?.electrical).toEqual(electrical);
    state().undo();
    expect(state().scene?.items).toHaveLength(1);
    expect(state().scene?.electrical).toEqual(electrical);
    state().redo();
    expect(state().scene?.electrical).toEqual(electrical);
  });

  it('keeps them when an AI proposal is taken over', () => {
    const merged = mergeAiProposal({ current: { ...fixture.request.scene, electrical }, proposal: proposalOf(), selection: ALL_SELECTED, room: fixture.room, products: productsById() });
    expect(merged.items.length).toBeGreaterThan(fixture.request.scene.items.length);
    expect(merged.electrical).toEqual(electrical);
  });
});
