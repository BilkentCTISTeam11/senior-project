import type { CeilingPlanRooms } from '@keyif/scene-engine';
import { api } from '../api/client';
import { useServerCapability } from '../api/capabilities';
import { ceilingPlanEnabled } from './planExport';

/** PRO-V2-11: `GET /homes/:id/plan-rooms` and `GET /home-designs/:id/plan-rooms`, published by apps/api/src/health/capabilities.ts. */
export const HOME_PLAN_ROOMS_CAPABILITY = 'home-plan-rooms@1';

/**
 * The read for the ceiling plan: of a home as it is, or of a home with the designs of one set. Undefined where the sheet is not offered: with
 * `VITE_CEILING_PLAN` off, or by a server without the read. All levels, because a sheet needs the tall rooms of the level below. The answer goes
 * to the engine as it is, which checks its format and every room.
 */
export function useCeilingPlanLoader(path: `/homes/${string}` | `/home-designs/${string}`): (() => Promise<CeilingPlanRooms>) | undefined {
  const { supported } = useServerCapability(HOME_PLAN_ROOMS_CAPABILITY);
  return ceilingPlanEnabled() && supported ? () => api<CeilingPlanRooms>(`${path}/plan-rooms`) : undefined;
}
