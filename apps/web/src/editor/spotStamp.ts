import {
  allowedLightProfileIds,
  lightSpecOf,
  resolveLightProfileType,
  stampSpotLook,
} from '@keyif/scene-engine';
import { type FixtureLight, type SceneDocument } from '@keyif/scene-schema';
import { type ProductLightSpec } from './lightProfiles.api';

/**
 * CV2-20 20d (spec 14.7) + S7-02 (Işık-2): applies `stampSpotLook` and preserves/drops `profileId` across
 * placement / replace / swap (`addItem`, `addBundle`, `replaceItem`, `swapFamilyMember`).
 * Returns the scene unchanged when there is nothing to write.
 */
export function withSpotStamp(
  scene: SceneDocument,
  itemId: string,
  product: {
    id: string;
    fixtureType: string;
    categorySlug?: string | null;
    asset?: { recessShape?: string | null } | null;
    lightSpec?: ProductLightSpec | null;
  },
  previous?: FixtureLight,
  previousProduct?: { id: string },
): { scene: SceneDocument; dropped: boolean } {
  // S7-02: if the previous item had an explicit `profileId`, preserve it across swaps for ANY lighting
  // product whose allowed profile list includes it; otherwise clear it with `dropped: true` (when swapping
  // into another lighting product) or silently (when swapping into a non-lighting product).
  if (previous?.profileId !== undefined) {
    const newLightType = resolveLightProfileType({
      fixtureType: product.fixtureType,
      categorySlug: product.categorySlug,
      recessShape: product.asset?.recessShape,
      productId: product.id,
      explicitLightType: product.lightSpec?.lightType,
    });
    const allowed = allowedLightProfileIds(newLightType);
    const keepProfile = newLightType !== null && allowed.includes(previous.profileId);
    const dropped = newLightType !== null && !keepProfile;
    const fixtures = scene.lighting.fixtures ?? [];
    const current = fixtures.find((fixture) => fixture.itemId === itemId);
    const next: FixtureLight = { itemId, on: true, intensity: 1, ...current };
    delete next.beam;
    delete next.optic;
    if (keepProfile) {
      next.profileId = previous.profileId;
    } else {
      delete next.profileId;
    }
    const same =
      current &&
      current.profileId === next.profileId &&
      current.beam === next.beam &&
      current.optic === next.optic;
    if (same || (!current && next.profileId === undefined)) {
      return { scene, dropped };
    }
    return {
      scene: {
        ...scene,
        lighting: { ...scene.lighting, fixtures: [...fixtures.filter((fixture) => fixture.itemId !== itemId), next] },
      },
      dropped,
    };
  }

  const stampedBeam = previousProduct ? lightSpecOf(previousProduct.id)?.beamDeg : undefined;
  const kept = {
    ...(previous?.beam === undefined || previous.beam === stampedBeam ? {} : { beam: previous.beam }),
    ...(previous?.optic === undefined ? {} : { optic: previous.optic }),
  };
  const releasedStamp = previous?.beam !== undefined && previous.beam === stampedBeam;
  // Nothing to write for the new product, but the old product's own beam must still leave the entry.
  const stamp = stampSpotLook({ productId: product.id, fixtureType: product.fixtureType, previous: kept }) ?? (releasedStamp ? { dropped: false } : null);
  if (!stamp) return { scene, dropped: false };
  // A cone the user set by hand (a legacy `angle`) is theirs: the new product's own beam does not replace it.
  const beam = kept.beam === undefined && previous?.beam === undefined && previous?.angle !== undefined ? undefined : stamp.beam;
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
