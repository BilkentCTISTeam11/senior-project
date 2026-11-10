import { stampSpotLook } from '@keyif/scene-engine';
import { type FixtureLight, type SceneDocument } from '@keyif/scene-schema';

/**
 * CV2-20 20d (spec 14.7): applies `stampSpotLook` to the `lighting.fixtures` entry of a placed item. The ONLY callers are the placement
 * entry points of the store (`addItem`, `addBundle` for each member, `replaceItem`, so `swapFamilyMember` too): never the default spots,
 * never a load or a normalise. Returns the scene unchanged (the same object) when there is nothing to write, so a legacy spot never gets
 * an entry it did not have: an entry makes the item "existing" for the AI.
 *
 * `previous` is the entry the item had before a replace or swap. `dropped` is true when a previous beam or optic did not fit the new
 * product (the editor then shows its notice, never silently).
 */
export function withSpotStamp(
  scene: SceneDocument,
  itemId: string,
  product: { id: string; fixtureType: string },
  previous?: FixtureLight,
): { scene: SceneDocument; dropped: boolean } {
  const kept = {
    ...(previous?.beam === undefined ? {} : { beam: previous.beam }),
    ...(previous?.optic === undefined ? {} : { optic: previous.optic }),
  };
  const stamp = stampSpotLook({ productId: product.id, fixtureType: product.fixtureType, previous: kept });
  if (!stamp) return { scene, dropped: false };
  // A cone the user set by hand (a legacy `angle`) is theirs: the new product's own beam does not replace it.
  const beam = previous?.beam === undefined && previous?.angle !== undefined ? undefined : stamp.beam;
  const fixtures = scene.lighting.fixtures ?? [];
  const current = fixtures.find((fixture) => fixture.itemId === itemId);
  const next: FixtureLight = { itemId, on: true, intensity: 1, ...current };
  delete next.beam;
  delete next.optic;
  if (beam !== undefined) {
    next.beam = beam;
    delete next.angle;
  }
  if (stamp.optic !== undefined) next.optic = stamp.optic;
  const same = current && current.beam === next.beam && current.optic === next.optic && current.angle === next.angle;
  if (same || (!current && next.beam === undefined && next.optic === undefined)) return { scene, dropped: stamp.dropped };
  return {
    scene: {
      ...scene,
      lighting: { ...scene.lighting, fixtures: [...fixtures.filter((fixture) => fixture.itemId !== itemId), next] },
    },
    dropped: stamp.dropped,
  };
}
