import { designOf, type DesignObstacle } from '@keyif/scene-engine';

/**
 * LV-8f §3.4: the design's joinery boxes and partial linings as the `obstacles` input of `resolveFloorPlacement`, with the item's real height (the engine
 * requires it alongside). `room` is the EFFECTIVE room (`designOf` of a raw room is empty). With no obstacles the result is empty, so a design without
 * joinery takes exactly the path it always had. Callers: the editor store (add, replace, move) and `buildPlacedItem` (captured / AI placement).
 */
export type JoineryPlacementInput = { obstacles: readonly DesignObstacle[]; itemHeight: number } | { obstacles?: undefined; itemHeight?: undefined };

export function joineryPlacementInput(room: Parameters<typeof designOf>[0], itemHeight: number): JoineryPlacementInput {
  const obstacles = designOf(room).obstacles;
  return obstacles.length > 0 ? { obstacles, itemHeight } : {};
}
