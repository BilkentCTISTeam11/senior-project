import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';
import { validateCeilingAreas } from './ceilingAreas';
import { validateRaisedAreas } from './raisedAreas';

/** LV-3s §6: `origin` is provenance; no validator or extruder reads it. */
describe('LV-3s: origin is ignored by validators and the extruder', () => {
  const origin = { source: 'SCAN', confidence: 'LOW', scanElevation: 0.3, analysis: 'lv2-1' } as const;
  const doc = (withOrigin: boolean) =>
    RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'CAPTURE',
      originClass: 'A',
      floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
      ceilingHeight: 2.7,
      raisedAreas: [{ id: 'r', x: 0.5, z: 0.5, width: 1, depth: 1, elevation: 0.3, ...(withOrigin ? { origin } : {}) }],
      ceilingAreas: [{ id: 'c', x: 3, z: 1, width: 1.5, depth: 1.5, elevation: 0.2, ...(withOrigin ? { origin } : {}) }],
      ceilingFrame: { width: 0.3, elevation: 0.1, ...(withOrigin ? { origin } : {}) },
    });

  it('renders the same geometry and the same validation with and without it', () => {
    const [a, b] = [doc(false), doc(true)];
    expect(b.raisedAreas[0]).toHaveProperty('origin');
    expect(JSON.stringify(extrudeRoom(b))).toBe(JSON.stringify(extrudeRoom(a)));
    expect(validateRaisedAreas(b)).toEqual(validateRaisedAreas(a));
    expect(validateCeilingAreas(b)).toEqual(validateCeilingAreas(a));
  });
});
