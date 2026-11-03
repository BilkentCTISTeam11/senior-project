/**
 * CV3-03 §5.4 — the doors, windows and openings on a run's wall, projected onto its frame. Room openings by wall index;
 * on an interior-wall face, the structure's openings (shared axis offsets, so both faces see them).
 */
import type { RoomDocument } from '@keyif/scene-schema';
import { openingFrameFootprint } from '../geometry';
import { OPENING_END_MARGIN } from '../openings';
import type { OpeningSpan, RunFrame } from './types';

type Opening = { id: string; type: OpeningSpan['type']; offset: number; width: number; height: number; sillHeight: number };

export function openingSpans(room: Pick<RoomDocument, 'openings' | 'structureOpenings'>, frame: RunFrame): OpeningSpan[] {
  const openings: Opening[] =
    frame.roomWallIndex !== null
      ? room.openings.filter((o) => o.wallIndex === frame.roomWallIndex)
      : (room.structureOpenings ?? []).filter((o) => o.structureId === frame.structureId);
  const { wall } = frame;
  return openings.map((o) => {
    const along = openingFrameFootprint(wall, o).corners.map(
      ([x, z]) => (x - wall.start[0]) * wall.dir[0] + (z - wall.start[1]) * wall.dir[1],
    );
    const margin = o.type === 'DOOR' ? OPENING_END_MARGIN : 0;
    const ts = along.map((a) => frame.sigma * (a - frame.fixedAlong));
    return {
      openingId: o.id,
      type: o.type,
      t0: Math.min(...ts) - margin,
      t1: Math.max(...ts) + margin,
      sill: o.sillHeight,
      top: o.sillHeight + o.height,
    };
  });
}
