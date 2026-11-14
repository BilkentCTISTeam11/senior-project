import { describe, expect, it } from 'vitest';
import { frameShiftZoneKinds } from '@keyif/scene-engine';
import { RoomsService } from './rooms.service';

/** LV-8 ADR-1 §6.1: a frame-shifting room PATCH is refused (409 ROOM_HAS_DESIGN_ZONES) while a design holds shifting zones. */
const gate = (scenes: unknown[]) => {
  const service = Object.create(RoomsService.prototype) as { prisma: unknown; assertNoShiftingDesignZones(id: string): Promise<void> };
  service.prisma = { design: { findMany: async () => scenes.map((scene, i) => ({ id: `d${i}`, scene })) } };
  return service.assertNoShiftingDesignZones('room').then(() => 'OK', (e: { getStatus(): number; getResponse(): { code: string } }) => `${e.getStatus()} ${e.getResponse().code}`);
};
describe('ROOM_HAS_DESIGN_ZONES gate', () => {
  it.each(['FLOOR_ZONE', 'CEILING_PRESET', 'CEILING_ZONE', 'NEW_WALL', 'CEILING_OPENING'])('%s blocks', async (kind) => {
    expect(await gate([{ designZones: [{ id: 'z', kind }] }])).toBe('409 ROOM_HAS_DESIGN_ZONES');
  });
  it('wall-keyed zones, unknown kinds, no layer and no designs never block', async () => {
    expect(await gate([{ designZones: [{ id: 'a', kind: 'WALL_ZONE' }, { id: 'b', kind: 'JOINERY' }, { id: 'c', kind: 'SPA' }] }, {}, { designZones: null }])).toBe('OK');
    expect(await gate([])).toBe('OK');
    expect(frameShiftZoneKinds('x')).toEqual([]);
  });
});
