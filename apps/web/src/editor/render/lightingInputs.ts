import { type BakeLightingFacts, canonicalBakePayload, effectiveRoom, renderLighting, withDesignedOpenings } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import { lightingAtTime } from '../lightingTime';
import { fixtureDimsOf } from '../three/fixtureLights';
import { currentRenderWebFacts } from './renderWebFacts';

/** One snapshot of loaded glazing, curtaining, skylights and plotted wall openings per render or bake. */
export function lightingInputs(room: RoomDocument, scene: SceneDocument, products: Record<string, EditorProduct>) {
  const designed = effectiveRoom(room, scene);
  const webFacts = currentRenderWebFacts(withDesignedOpenings(room, designed), scene, products);
  const fixtures = fixtureDimsOf(products);
  const at = (time: 'day' | 'night' | null) => renderLighting({
    room, scene: { ...scene, lighting: lightingAtTime(scene.lighting, time) }, fixtures, webFacts,
  });
  return { designed, webFacts, at };
}

/** Never sign the local day/night choice, the camera, or a short-lived catalogue URL. */
export function bakeLightingSnapshot(room: RoomDocument, scene: SceneDocument, products: Record<string, EditorProduct>) {
  const input = lightingInputs(room, scene, products);
  const day = input.at('day');
  // Sign the model identity and availability, never a signed URL or a mobile derivative filename.
  // A restored asset or a replacement of the same dimensions can move emitters and alter shadows.
  const models = scene.items.flatMap((item) => {
    const product = products[item.productId];
    if (!product || item.config) return [];
    const pinned = product.assetVersions?.find((a) => a.version === item.assetVersion);
    const asset = product.asset;
    const version = pinned?.glbUrl ? pinned.version : asset?.version;
    return [{
      id: item.id, assetId: asset?.version === version ? asset?.id : undefined, version,
      available: Boolean(pinned?.glbUrl || asset?.glbUrl),
      validatedId: product.currentValidatedAsset?.glbUrl ? product.currentValidatedAsset.id : undefined,
    }];
  });
  const lightingFacts: BakeLightingFacts = {
    ...(models.length ? { models } : {}),
    fixtures: day.lights.map(({ customIesUrl, ...light }) => {
      if (!customIesUrl) return light;
      const ies = light.productId ? products[light.productId]?.lightSpec?.customIes : null;
      return { ...light, photometry: ies?.sha256 || customIesUrl.split(/[?#]/)[0] };
    }),
    // A saved sun at zero returns no openings. The complementary moon can still illuminate the room.
    openings: day.daylight.on ? day.daylight.openings : input.at('night').daylight.openings,
    openDoors: input.webFacts.openDoors,
  };
  return { ...input, day, lightingFacts };
}

export function editorBakePayload(room: RoomDocument, scene: SceneDocument, products: Record<string, EditorProduct>) {
  const { lightingFacts } = bakeLightingSnapshot(room, scene, products);
  return canonicalBakePayload(room, scene, lightingFacts);
}
