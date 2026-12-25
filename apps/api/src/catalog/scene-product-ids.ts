import { openingProductIds, surfaceProductIds } from '@keyif/scene-engine';
import { type SceneDocument } from '@keyif/scene-schema';

/** Every product id a scene refers to: placed items, finishes (zones included), doors and windows. */
export const sceneProductIds = (scene: SceneDocument): string[] => [
  ...new Set([...scene.items.map((i) => i.productId), ...surfaceProductIds(scene), ...openingProductIds(scene)]),
];
