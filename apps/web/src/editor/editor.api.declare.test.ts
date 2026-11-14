import { describe, expect, it } from 'vitest';
import { declaredSceneCapabilities, missingSceneCapabilities, SUPPORTED_SCENE_CAPABILITIES } from './editor.api';
import { emptyScene, type SceneDocument } from '@keyif/scene-schema';

const withWall = (): SceneDocument => ({ ...emptyScene('r'), designZones: [{ id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1 }] } as SceneDocument);

describe('LV-8f: design-walls-v1 declaration (spec section 6)', () => {
  it('is NOT declared by default: the pinned production list is unchanged and a wall zone design opens read-only', () => {
    expect(declaredSceneCapabilities(false)).toEqual(['custom-furniture-v1', 'custom-furniture-v2', 'modular-v1', 'recess-ceiling-v1', 'curtain-layers-v1', 'skirting-v1', 'material-color-v1', 'design-zones-v1']);
    // vitest runs without the override
    expect(SUPPORTED_SCENE_CAPABILITIES).toEqual(declaredSceneCapabilities(false));
    expect(missingSceneCapabilities(withWall())).toEqual(['design-walls-v1']);
  });

  it('the dev/e2e override adds only design-walls-v1 (design-openings-v1 stays undeclared) and then a wall zone design is editable', () => {
    const declared = declaredSceneCapabilities(true);
    expect(declared).toEqual([...declaredSceneCapabilities(false), 'design-walls-v1']);
    expect(declared).not.toContain('design-openings-v1');
  });
});
