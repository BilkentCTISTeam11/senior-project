import { describe, expect, it } from 'vitest';
import { declaredSceneCapabilities, missingSceneCapabilities, SUPPORTED_SCENE_CAPABILITIES } from './editor.api';
import { emptyScene, requiredSceneCapabilities, type SceneDocument } from '@keyif/scene-schema';

const withWall = (): SceneDocument => ({ ...emptyScene('r'), designZones: [{ id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1 }] } as SceneDocument);
const BASE = ['custom-furniture-v1', 'custom-furniture-v2', 'modular-v1', 'recess-ceiling-v1', 'curtain-layers-v1', 'skirting-v1', 'material-color-v1', 'design-zones-v1'];

describe('LV-8f-3: design-walls-v1 declaration (spec section 6)', () => {
  it('is declared by default now: the build renders every kind of the family, so a wall zone design opens editable', () => {
    expect(declaredSceneCapabilities(true)).toEqual([...BASE, 'design-walls-v1']);
    // vitest runs without VITE_DECLARE_DESIGN_WALLS: unset = declared (the ship default).
    expect(SUPPORTED_SCENE_CAPABILITIES).toEqual(declaredSceneCapabilities(true));
    expect(missingSceneCapabilities(withWall())).toEqual([]);
  });

  it('the override VITE_DECLARE_DESIGN_WALLS=0 withdraws the declaration (rollback without a revert): such a build opens a wall zone design read-only', () => {
    const withdrawn = declaredSceneCapabilities(false);
    expect(withdrawn).toEqual(BASE);
    expect(requiredSceneCapabilities(withWall()).filter((key) => !withdrawn.includes(key))).toEqual(['design-walls-v1']);
  });

  it('design-openings-v1 stays undeclared', () => {
    expect(declaredSceneCapabilities(true)).not.toContain('design-openings-v1');
  });
});
