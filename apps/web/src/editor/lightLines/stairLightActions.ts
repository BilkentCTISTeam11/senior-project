import { stairHasWall, stairLightRuns, type LightStair } from '@keyif/scene-engine';
import { isDesignZoneOfKind, type DesignZone, type StairLight } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { newZoneId, zonesOf } from '../designZones/designZoneActions';
import { commitLines, type LineNotice } from './lightLineActions';

export const stairLightsOf = (zones: readonly DesignZone[]): StairLight[] => zones.filter((z): z is StairLight => isDesignZoneOfKind(z, 'STAIR_LIGHT'));

/** One undo step, and only for a light the engine draws on this stair. */
function commitStair(light: StairLight): LineNotice | null {
  const result = stairLightRuns(light, useEditorStore.getState().lightStairs);
  if (!result.ok) return { code: result.code };
  const zones = zonesOf();
  return commitLines(zones.some((z) => z.id === light.id) ? zones.map((z) => (z.id === light.id ? light : z)) : [...zones, light], light.id);
}

export const createStairLight = (connectionId: string): LineNotice | null => commitStair({ id: newZoneId(), kind: 'STAIR_LIGHT', connectionId, mode: 'NOSING', every: 1 });

/** A wall spot takes the side with a wall when none is chosen yet. */
export function patchStairLight(light: StairLight, stair: LightStair, patch: Partial<Pick<StairLight, 'mode' | 'every' | 'side'>>): LineNotice | null {
  const next = { ...light, ...patch };
  if (next.mode === 'WALL_SPOT' && next.side === undefined) next.side = !stairHasWall(stair, 'LEFT') && stairHasWall(stair, 'RIGHT') ? 'RIGHT' : 'LEFT';
  return commitStair(next);
}
