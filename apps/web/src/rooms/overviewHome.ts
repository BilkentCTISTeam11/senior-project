import { homeStairs, isDollhouseDrawable } from '@keyif/scene-engine';
import { spaceToHome } from '@keyif/scene-schema';
import type { HomeDetail } from './homes.api';
import type { OverviewHome } from './overviewStage';

/**
 * The overview's home model for a page (ids, level elevations, room boxes and stair ends) without extruding any room: a page
 * only needs it to read and write the stage (URL on the web page, component state in the embed), to name the parent stage and
 * to list the stairs. `HomeOverview` builds its own, with exact boxes, for the camera.
 */
export function pageOverviewHome(home: HomeDetail, viewAngle: number): OverviewHome {
  const elevationOf = new Map(home.levels.map((l) => [l.id, l.elevation]));
  const rooms = home.spaces.filter((s) => isDollhouseDrawable(s, home.levels)).map((s) => {
    const elevation = elevationOf.get(s.levelId)!;
    const points = s.room.floorPolygon.map((p) => spaceToHome(s, elevation, [p[0], p[1]]));
    const y = elevation + s.elevation;
    return {
      spaceId: s.id,
      levelId: s.levelId,
      box: {
        minX: Math.min(...points.map((p) => p.x)), maxX: Math.max(...points.map((p) => p.x)),
        minZ: Math.min(...points.map((p) => p.z)), maxZ: Math.max(...points.map((p) => p.z)),
        minY: y - 0.1, maxY: y + s.room.ceilingHeight,
      },
    };
  });
  const stairs = homeStairs(home, (sp) => isDollhouseDrawable(sp, home.levels))
    .filter((s) => s.layout && s.params && s.lowerLevelId !== null && s.upperLevelId !== null)
    .map((s) => ({ connectionId: s.connectionId, lowerLevelId: s.lowerLevelId!, upperLevelId: s.upperLevelId! }));
  return { levels: home.levels.map((l) => ({ id: l.id, elevation: l.elevation })), rooms, stairs, viewAngle };
}
