import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import {
  allowedLightProfileIds,
  BUILT_IN_LIGHT_PROFILES,
  FIXTURE_TYPE_LIGHT_TYPES,
  LIGHT_PROFILE_BY_ID,
  LIGHT_PROFILE_TYPES,
  LIGHT_TYPE_ALLOWED_PROFILES,
  profileIdFromLegacySpotLook,
  resolveFixtureProfile,
  resolveLightProfileType,
  spotFallbackFromProfileId,
} from './lightProfiles';
import { type FixtureDims } from './lighting';
import { renderLights } from './renderLights';

const PROFILES_JSON_PATH = resolve(__dirname, '../../../apps/api/prisma/seed/ies/profiles.json');
const manifest = JSON.parse(readFileSync(PROFILES_JSON_PATH, 'utf8')) as {
  profiles: { id: string; name: { tr: string; en: string }; file: string; symmetric: boolean; lumens: number; cct: number }[];
  types: Record<string, string[]>;
};

describe('S7-02 lightProfiles catalogue mirror', () => {
  it('matches apps/api/prisma/seed/ies/profiles.json exactly (24 profiles, 13 types)', () => {
    expect(BUILT_IN_LIGHT_PROFILES).toHaveLength(24);
    expect(BUILT_IN_LIGHT_PROFILES).toEqual(manifest.profiles);
    expect(LIGHT_PROFILE_TYPES).toHaveLength(13);
    expect(Object.keys(LIGHT_TYPE_ALLOWED_PROFILES).sort()).toEqual(Object.keys(manifest.types).sort());
    for (const [type, ids] of Object.entries(manifest.types)) {
      expect(LIGHT_TYPE_ALLOWED_PROFILES[type as keyof typeof LIGHT_TYPE_ALLOWED_PROFILES], type).toEqual(ids);
      for (const id of ids) {
        expect(LIGHT_PROFILE_BY_ID[id], `${type} -> ${id}`).toBeDefined();
      }
    }
  });

  it('resolves LightProfileType from fixtureType, categorySlug, recessShape, and explicit override', () => {
    expect(resolveLightProfileType({ fixtureType: 'NONE' })).toBeNull();
    expect(resolveLightProfileType({ fixtureType: 'SPOT' })).toBe('spot');
    expect(resolveLightProfileType({ fixtureType: 'SPOT', categorySlug: 'ray-spot' })).toBe('track-spot');
    expect(resolveLightProfileType({ fixtureType: 'SPOT', recessShape: 'CIRCLE' })).toBe('downlight');
    expect(resolveLightProfileType({ fixtureType: 'SPOT', explicitLightType: 'wall-washer' })).toBe('wall-washer');
    // Invalid explicitLightType for SPOT is ignored
    expect(resolveLightProfileType({ fixtureType: 'SPOT', explicitLightType: 'chandelier' })).toBe('spot');
    expect(resolveLightProfileType({ fixtureType: 'PENDANT' })).toBe('pendant');
    expect(resolveLightProfileType({ fixtureType: 'PENDANT', categorySlug: 'plafonyer' })).toBe('ceiling-flush');
    expect(resolveLightProfileType({ fixtureType: 'CHANDELIER' })).toBe('chandelier');
    expect(resolveLightProfileType({ fixtureType: 'PANEL' })).toBe('led-panel');
    expect(resolveLightProfileType({ fixtureType: 'LINEAR' })).toBe('linear');
    expect(resolveLightProfileType({ fixtureType: 'SCONCE' })).toBe('wall-sconce');
    expect(resolveLightProfileType({ fixtureType: 'FLOOR_LAMP' })).toBe('floor-lamp');
    expect(resolveLightProfileType({ fixtureType: 'TABLE_LAMP' })).toBe('table-lamp');
    expect(resolveLightProfileType({ fixtureType: 'LED_STRIP' })).toBe('led-strip');
    expect(FIXTURE_TYPE_LIGHT_TYPES.SPOT).toEqual(['spot', 'track-spot', 'downlight', 'wall-washer']);
  });

  it('profileIdFromLegacySpotLook always returns an allowed profile for every LightProfileType', () => {
    const optics = [undefined, 'CLEAR', 'OPAL', 'HONEYCOMB', 'SPREAD', 'OVAL', 'WASH'] as const;
    const beams = [undefined, 10, 15, 24, 36, 45, 60, 90, 100, 120] as const;
    for (const lightType of LIGHT_PROFILE_TYPES) {
      const allowed = allowedLightProfileIds(lightType);
      for (const optic of optics) {
        for (const beam of beams) {
          const result = profileIdFromLegacySpotLook({
            lightType,
            ...(beam === undefined ? {} : { beam }),
            ...(optic === undefined ? {} : { optic }),
          });
          expect(allowed, `${lightType} beam=${beam} optic=${optic} -> ${result}`).toContain(result);
        }
      }
    }
    expect(profileIdFromLegacySpotLook({ lightType: 'downlight', optic: 'WASH' })).toBe('wallwasher');
    expect(profileIdFromLegacySpotLook({ lightType: 'spot', optic: 'WASH' })).toBe('spot-60');
    expect(profileIdFromLegacySpotLook({ lightType: 'spot', beam: 24 })).toBe('spot-24');
    expect(profileIdFromLegacySpotLook({ lightType: 'track-spot', beam: 24 })).toBe('track-spot-24');
  });

  it('resolveFixtureProfile applies strict precedence: override.profileId > legacy beam/optic > customIes > vendor profileId > default', () => {
    const base = {
      fixtureType: 'SPOT' as const,
      recessShape: 'CIRCLE',
      productLightSpec: {
        profileId: 'downlight-batwing',
        customIesUrl: 'https://cdn.example/products/p1/ies/custom.ies',
      },
    };
    // 1. Valid override.profileId wins over customIes and vendor profile
    expect(resolveFixtureProfile({ ...base, override: { profileId: 'wallwasher' } })).toMatchObject({
      lightType: 'downlight',
      activeProfileId: 'wallwasher',
      usesCustomIes: false,
      explicitProfileChoice: true,
    });
    // Disallowed override.profileId is ignored -> falls through to customIes
    expect(resolveFixtureProfile({ ...base, override: { profileId: 'chandelier' } })).toMatchObject({
      activeProfileId: null,
      usesCustomIes: true,
    });
    // 2. Legacy beam/optic wins over customIes
    expect(resolveFixtureProfile({ ...base, override: { beam: 36 } })).toMatchObject({
      activeProfileId: 'spot-36',
      usesCustomIes: false,
    });
    // 3. Custom IES wins over vendor profileId
    expect(resolveFixtureProfile(base)).toMatchObject({
      activeProfileId: null,
      usesCustomIes: true,
      defaultProfileId: 'downlight-batwing',
    });
    // 4. Vendor profileId wins over type default when no custom IES
    expect(resolveFixtureProfile({ ...base, productLightSpec: { profileId: 'downlight-batwing' } })).toMatchObject({
      activeProfileId: 'downlight-batwing',
      usesCustomIes: false,
      explicitProfileChoice: true,
    });
    // 5. Fallback to first allowed profile when unconfigured
    expect(resolveFixtureProfile({ fixtureType: 'FLOOR_LAMP' })).toMatchObject({
      lightType: 'floor-lamp',
      activeProfileId: 'lamp-shade',
      explicitProfileChoice: false,
    });
  });

  it('spotFallbackFromProfileId returns nominal beamDeg and wall-wash flag', () => {
    expect(spotFallbackFromProfileId('spot-24')).toEqual({ beamDeg: 24, isWallWash: false });
    expect(spotFallbackFromProfileId('wallwasher')).toEqual({ beamDeg: 60, isWallWash: true });
    expect(spotFallbackFromProfileId('chandelier')).toBeNull();
  });
});

describe('S7-02 renderLights profile integration (B1)', () => {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'A',
    floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
    ceilingHeight: 2.7,
    openings: [],
  });

  it('uses productLightSpec lumens/cct, explicit profileId beamDeg & wallwasher aim, and customIesUrl without breaking defaults', () => {
    const fixtures = new Map<string, FixtureDims>([
      [
        'p-spot',
        {
          productId: 'p-spot',
          fixtureType: 'SPOT',
          width: 0.1,
          depth: 0.1,
          height: 0.06,
          anchorType: 'CEILING',
          recessShape: 'CIRCLE',
          lightSpec: { profileId: 'downlight-batwing', lumens: 1100, cct: 3500 },
        },
      ],
      [
        'p-custom',
        {
          productId: 'p-custom',
          fixtureType: 'PENDANT',
          width: 0.4,
          depth: 0.4,
          height: 0.3,
          anchorType: 'CEILING',
          lightSpec: { customIesUrl: 'https://cdn.example/products/p-custom/ies/m.ies' },
        },
      ],
      [
        'p-linear',
        {
          productId: 'p-linear',
          fixtureType: 'LINEAR',
          width: 2,
          depth: 0.08,
          height: 0.06,
          anchorType: 'CEILING',
        },
      ],
    ]);

    const baseScene = emptyScene('r1');
    const scene = {
      ...baseScene,
      items: [
        { id: 'i-spot', productId: 'p-spot', position: { x: 0.6, y: 2.7, z: 2 }, rotationY: 0, anchor: 'CEILING' as const },
        { id: 'i-custom', productId: 'p-custom', position: { x: 2.5, y: 2.4, z: 2 }, rotationY: 0, anchor: 'CEILING' as const },
        { id: 'i-linear', productId: 'p-linear', position: { x: 2.5, y: 2.7, z: 1 }, rotationY: 0, anchor: 'CEILING' as const },
      ],
      lighting: {
        ...baseScene.lighting,
        fixtures: [{ itemId: 'i-spot', on: true, intensity: 1, profileId: 'wallwasher' }],
      },
    };

    const lights = renderLights({ room, scene, fixtures });
    const spot = lights.find((l) => l.id === 'i-spot')!;
    const custom = lights.find((l) => l.id === 'i-custom')!;
    const linear = lights.find((l) => l.id === 'i-linear')!;

    expect(spot).toMatchObject({
      lumens: 1100,
      estimated: false,
      cctK: 3500,
      beamDeg: 60,
      profileId: 'wallwasher',
    });
    // Wallwasher near x=0 wall aims toward -x (not straight down [0,-1,0])
    expect(spot.direction[0]).toBeLessThan(-0.1);

    expect(custom).toMatchObject({
      customIesUrl: 'https://cdn.example/products/p-custom/ies/m.ies',
      estimated: true,
      cctK: 3000,
    });
    expect(custom.profileId).toBeUndefined();

    // LV-10: the default profile supplies distribution and CCT. The per-metre estimate still sets the flux.
    expect(linear).toMatchObject({
      lumens: 3600,
      estimated: true,
      cctK: 4000,
      profileId: 'linear-troffer',
    });
  });

  it('ignores disallowed override.profileId without narrowing SPOT beamDeg (review B1)', () => {
    const fixtures = new Map<string, FixtureDims>([
      ['p-plain-spot', { productId: 'p-plain-spot', fixtureType: 'SPOT', width: 0.1, depth: 0.1, height: 0.05, anchorType: 'CEILING' }],
    ]);
    const baseScene = emptyScene('r1');
    const scene = {
      ...baseScene,
      items: [{ id: 's1', productId: 'p-plain-spot', position: { x: 2.5, y: 2.7, z: 2 }, rotationY: 0, anchor: 'CEILING' as const }],
      lighting: {
        ...baseScene.lighting,
        fixtures: [{ itemId: 's1', on: true, intensity: 1, profileId: 'chandelier' }],
      },
    };
    const lights = renderLights({ room, scene, fixtures });
    expect(lights[0]).toMatchObject({ beamDeg: 100 });
    expect(lights[0]?.profileId).toBeUndefined();
  });
});
