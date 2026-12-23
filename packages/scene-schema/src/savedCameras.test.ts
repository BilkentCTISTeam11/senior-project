import { describe, expect, it } from 'vitest';
import { SAVED_CAMERAS_MAX, SavedCameraSchema, SceneDocumentSchema, emptyScene, requiredSceneCapabilities } from './index';

const camera = {
  id: 'cam-1',
  name: 'H1',
  mode: 'ORBIT' as const,
  position: [1.5, 1.2, 3.25] as [number, number, number],
  target: [2, 1.1, 0.5] as [number, number, number],
  fov: 50,
};

describe('S1-01 saved cameras', () => {
  it('a scene without cameras parses unchanged and needs no capability', () => {
    const scene = emptyScene('room');
    expect(scene.cameras).toBeUndefined();
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, cameras: [] })).toEqual([]);
  });

  it('a scene with a camera round-trips it exactly and needs saved-cameras-v1', () => {
    const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), cameras: [{ ...camera, aspect: 1.6 }] });
    expect(scene.cameras).toEqual([{ ...camera, aspect: 1.6 }]);
    expect(requiredSceneCapabilities(scene)).toEqual(['saved-cameras-v1']);
  });

  it('elevation cameras carry their wall; names are trimmed and bounded', () => {
    expect(SavedCameraSchema.parse({ ...camera, mode: 'ELEVATION', elevationWall: 2 }).elevationWall).toBe(2);
    expect(SavedCameraSchema.parse({ ...camera, name: '  Gece  ' }).name).toBe('Gece');
    expect(SavedCameraSchema.safeParse({ ...camera, name: '   ' }).success).toBe(false);
    expect(SavedCameraSchema.safeParse({ ...camera, name: 'x'.repeat(61) }).success).toBe(false);
    expect(SavedCameraSchema.safeParse({ ...camera, elevationWall: -1 }).success).toBe(false);
  });

  it('refuses the views that are not saved, bad numbers and too many cameras', () => {
    for (const mode of ['TOP_DOWN', 'FLOOR_PLAN', 'WALKTHROUGH'])
      expect(SavedCameraSchema.safeParse({ ...camera, mode }).success).toBe(false);
    expect(SavedCameraSchema.safeParse({ ...camera, fov: 5 }).success).toBe(false);
    expect(SavedCameraSchema.safeParse({ ...camera, position: [1, Number.NaN, 2] }).success).toBe(false);
    expect(SavedCameraSchema.safeParse({ ...camera, target: [1, 2] }).success).toBe(false);
    const many = Array.from({ length: SAVED_CAMERAS_MAX + 1 }, (_, i) => ({ ...camera, id: `c${i}` }));
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('room'), cameras: many }).success).toBe(false);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('room'), cameras: many.slice(1) }).success).toBe(true);
  });
});

describe('v1-7a vertical shift (saved-cameras-v2)', () => {
  const level = { ...camera, target: [2, 1.2, 0.5] as [number, number, number] };

  it('round-trips the shift, and only a scene with one needs saved-cameras-v2', () => {
    const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), cameras: [camera, { ...level, id: 'cam-2', verticalShift: -0.35 }] });
    expect(scene.cameras?.[1]?.verticalShift).toBe(-0.35);
    expect(requiredSceneCapabilities(scene)).toEqual(['saved-cameras-v1', 'saved-cameras-v2']);
    expect(requiredSceneCapabilities({ ...scene, cameras: [camera] })).toEqual(['saved-cameras-v1']);
  });

  it('the shift is a fraction of the frame height within ±1', () => {
    for (const verticalShift of [-1, 0, 1]) expect(SavedCameraSchema.safeParse({ ...level, verticalShift }).success).toBe(true);
    for (const verticalShift of [-1.01, 1.01, Number.NaN, '0.2']) expect(SavedCameraSchema.safeParse({ ...level, verticalShift }).success).toBe(false);
  });

  it('a tilted camera with a shift still parses (the reading rule ignores the shift), so a stored design always opens', () => {
    expect(SavedCameraSchema.safeParse({ ...camera, verticalShift: 0.2 }).success).toBe(true);
  });
});
