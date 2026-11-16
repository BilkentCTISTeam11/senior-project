import { useEffect, useMemo } from 'react';
import { homeBoxes, type DollhouseRooms, type HomeContents } from '@keyif/scene-engine';
import { buildBoxSet, disposeBoxSet, type BoxSet } from './homeBoxMeshes';

/**
 * The boxes of `contents` for the rooms of `ctx`, built once per (rooms, contents) pair: a camera move, a selection or a stage change
 * inside the level re-renders the views but leaves both inputs alone, so no instance buffer is rebuilt. `null` when there is nothing to
 * draw (no contents, a 404, a `contents` for a level the view does not draw, an engine failure: never an error in the view). The set is
 * disposed when the inputs change and on unmount.
 */
export function useBoxSet(ctx: DollhouseRooms, contents: HomeContents | null | undefined): BoxSet | null {
  const set = useMemo(() => {
    if (!contents || contents.rooms.length === 0) return null;
    try {
      const boxes = homeBoxes(ctx, contents);
      return boxes.rooms.length > 0 ? buildBoxSet(boxes) : null;
    } catch (error) {
      if (typeof console !== 'undefined') console.warn('[homeBoxes] no furniture boxes are drawn', error);
      return null;
    }
  }, [ctx, contents]);
  useEffect(() => (set ? () => disposeBoxSet(set) : undefined), [set]);
  return set;
}
