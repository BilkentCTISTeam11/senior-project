import {
  layoutUnreachableOpenings, placeAccents, validateScene, type LayoutInput, type ProductDims, type SpatialDestination,
} from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { afterEach, expect, it, vi } from 'vitest';
import { verifyAuthoritativeIntent, authoritativeIntentOf } from '../../../src/ai/propose/authoritative-intent';
import { build, execute, helpersFor } from './harness';

afterEach(() => vi.unstubAllEnvs());

const closer: SpatialDestination = { kind: 'closer', referenceId: 'tv-1', amount: 'little' };
const east: SpatialDestination = { kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.3 };
const move = (scene: SceneDocument, id: string, dx: number): SceneDocument => ({
  ...scene, items: scene.items.map(item => item.id === id ? { ...item, position: { ...item.position, x: item.position.x + dx } } : item),
});

it.each(['off', 'shadow', 'on'] as const)('recovers from the omitted lamp extra and preserves the scene (%s)', async (executor) => {
  const { world, scene } = build('living');
  const originalRequest = 'Move the lamp a little closer to the TV stand while keeping it next to the sofa.';
  let transmitted = '';
  const run = await execute({
    world, scene, brief: 'Move the lamp a little closer to the TV stand.', userRequest: originalRequest, executor,
    extraConstraints: ['keep it next to the sofa'], moveItemIds: ['lamp-1'], reference: 'tv-1', canonical: [closer],
    relations: request => {
      const data = request.messages[0]?.content[1] as { text: string };
      transmitted = data.text;
      const aliases = helpersFor(request, scene);
      return { relations: [{ item: aliases.moved, beside: { itemId: aliases.fixed('sofa-1'), side: 'left', gapM: 0.15 } }] };
    },
  });
  expect(run.thrown).toBeUndefined();
  expect(JSON.parse(transmitted.split('\n')[1]!).authoritativeIntent).toMatchObject({
    originalRequest,
    requirements: [
      { id: 'destination:1', source: 'canonical', predicate: { kind: 'closer', referenceId: expect.stringMatching(/^e\d+$/) } },
      { id: 'extra:1', source: 'user_extra', text: 'keep it next to the sofa' },
    ],
  });
  expect(run.out?.intentOutcome).toMatchObject({
    status: 'recovery_needed', recovery: { reason: 'UNVERIFIED_REQUIREMENTS' },
    requirements: [
      { id: 'destination:1', itemId: 'lamp-1', source: 'canonical', status: 'unmet' },
      { id: 'extra:1', itemId: 'lamp-1', source: 'user_extra', status: 'unverified' },
    ],
  });
  expect(run.out?.scene).toEqual(scene);
  expect(run.out?.warnings.map(w => w.code)).toContain('LAYOUT_INTENT_RECOVERY_NEEDED');
});

it.each(['off', 'shadow'] as const)('keeps the valid solver pose when the actual accent pass would undo the destination (%s)', async (executor) => {
  vi.stubEnv('AI_SEATING_GROUPS', 'true');
  const { world, scene: built } = build('living');
  const scene = { ...built, items: built.items.map(item => item.id === 'lamp-1' ? { ...item, position: { x: 0.23, y: 0, z: 0.23 } } : item) };
  const targetId = 'lamp-1', proposed = move(scene, targetId, 0.3);
  const solvedItem = proposed.items.find(i => i.id === targetId)!;
  let polished: SceneDocument | undefined;
  let products: ReadonlyMap<string, ProductDims> | undefined;
  const layout = {
    run: async (input: LayoutInput) => {
      products = input.products;
      const validation = validateScene(input.room, proposed, new Map(input.products));
      expect(validation.issues.filter(i => i.severity === 'BLOCK')).toEqual([]);
      const unreachableOpeningIds = layoutUnreachableOpenings({ room: input.room, products: input.products }, proposed);
      expect(unreachableOpeningIds).toEqual([]);
      polished = placeAccents({
        room: input.room, scene: proposed, input: scene, products: input.products, placedIds: new Set([targetId]), movedIds: new Set([targetId]),
      }).scene;
      return {
        status: 'COMPLETE' as const, scene: proposed, placed: [solvedItem], unplaced: [], validation, unreachableOpeningIds,
        relationErrors: [], litFixtureItemIds: [], unlitFixtureItemIds: [], search: { cost: 0, total: 0 },
      };
    },
  };
  const run = await execute({
    world, scene, brief: 'Move the lamp east 30 cm.', moveItemIds: [targetId], canonical: [east],
    executor, hierarchical: 'off', layout, relations: request => ({ relations: [{ item: helpersFor(request, scene).moved }] }),
  });
  const intent = authoritativeIntentOf({ brief: '', moveItemIds: [targetId], canonicalDestination: [east] });
  expect(verifyAuthoritativeIntent({ intent, baseline: scene, scene: polished!, room: world.room, products: products! }).status).toBe('unresolved');
  expect(run.thrown).toBeUndefined();
  expect(run.out?.scene.items.find(i => i.id === targetId)).toEqual(solvedItem);
  expect(run.out?.intentOutcome).toMatchObject({ status: 'satisfied', requirements: [{ predicate: 'displacement', status: 'satisfied' }] });
});

it('a conflicting pair of numbered clauses cannot be returned as satisfied', async () => {
  const { world, scene } = build('living');
  const west: SpatialDestination = { ...east, direction: 'west' };
  const run = await execute({
    world, scene, brief: 'Move the lamp east and west 30 cm.', moveItemIds: ['lamp-1'], executor: 'on', hierarchical: 'off',
    canonical: [east, west], relations: () => { throw Error('Unexpected relations call'); },
  });
  expect(run.thrown).toBeUndefined();
  expect(run.out?.intentOutcome?.status).not.toBe('satisfied');
  const requirements = run.out?.intentOutcome?.requirements ?? [];
  expect(requirements.map(r => r.id)).toEqual(['destination:1', 'destination:2']);
  expect(requirements.filter(r => r.status === 'satisfied').length).toBeLessThan(2);
});

it.each([
  ['off', 'off'], ['shadow', 'off'], ['off', 'experimental'],
] as const)('checks the legacy final scene regardless of selector or executor mode (%s / %s)', async (executor, hierarchical) => {
  const { world, scene } = build('living');
  const targetId = 'lamp-1', wrong = move(scene, targetId, -0.3);
  const run = await execute({
    world, scene, brief: 'Move the lamp east 30 cm.', moveItemIds: [targetId], canonical: [east],
    executor, hierarchical, relations: request => ({ relations: [{ item: helpersFor(request, scene).moved }] }),
    layout: {
      run: async input => ({
        status: 'COMPLETE', scene: wrong, placed: wrong.items.filter(item => item.id === targetId), unplaced: [],
        validation: validateScene(input.room, wrong, new Map(input.products)), relationErrors: [],
        unreachableOpeningIds: layoutUnreachableOpenings({ room: input.room, products: input.products }, wrong),
        litFixtureItemIds: [], unlitFixtureItemIds: [], search: { cost: 0, total: 0 },
      }),
    },
  });
  expect(run.thrown).toBeUndefined();
  expect(run.out?.scene).toEqual(scene);
  expect(run.out?.intentOutcome).toMatchObject({ status: 'unresolved', requirements: [{ id: 'destination:1', status: 'unmet' }] });
  expect(run.out?.warnings.map(w => w.code)).toContain('LAYOUT_INTENT_UNRESOLVED');
});

it('does not apply one clause while the other needs an unavailable point of view', async () => {
  const { world, scene } = build('living');
  const view: SpatialDestination = { kind: 'displacement', direction: 'left', frame: 'view', distanceM: 0.3 };
  const run = await execute({
    world, scene, brief: 'Move the lamp east and left by 30 cm.', moveItemIds: ['lamp-1'], canonical: [east, view],
    executor: 'on', hierarchical: 'off', relations: () => { throw Error('Unexpected relations call'); },
  });
  expect(run.thrown).toBeUndefined();
  expect(run.out?.scene).toEqual(scene);
  expect(run.out?.intentOutcome).toMatchObject({ status: 'unsupported', requirements: [
    { id: 'destination:1', status: 'unmet' }, { id: 'destination:2', status: 'unsupported' },
  ] });
});

it('recovers when a proposed world move cannot be checked against an explicit view prohibition', async () => {
  const { world, scene } = build('living');
  const run = await execute({
    world, scene, brief: 'Move the lamp east 30 cm.', userRequest: 'Move the lamp east 30 cm, but do not move it left.',
    moveItemIds: ['lamp-1'], canonical: [east], executor: 'on', hierarchical: 'off',
    relations: () => { throw Error('Unexpected relations call'); },
  });
  expect(run.thrown).toBeUndefined();
  expect(run.out?.scene).toEqual(scene);
  expect(run.out?.intentOutcome).toMatchObject({
    status: 'recovery_needed', recovery: { reason: 'UNVERIFIED_REQUIREMENTS' },
    requirements: [{ id: 'destination:1', status: 'unmet' }, { id: 'prohibition:1', predicate: 'notDirection', source: 'prohibition' }],
  });
});
