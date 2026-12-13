import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { CABINET_MATERIAL_KEYS, MATERIAL_SLOTS, WORKTOP_MATERIAL_KEYS } from '@keyif/scene-engine';
import {
  CABINET_FINISH_LOOKS,
  CABINET_MATERIALS,
  CABINET_SLOT_DEFAULTS,
  cabinetFinishOf,
  cabinetLookOf,
  CEILING_MATERIALS,
  DEFAULT_CEILING_KEY,
  FLOOR_MATERIALS,
  groupedWallMaterials,
  type MaterialGroup,
  materialByKey,
  resolveCeilingKey,
  WALL_MATERIALS,
  wallMaterialsInGroup,
} from './materials';

/** The library as it shipped before the colour expansion: saved scenes point at these keys. */
const ORIGINAL_WALL_KEYS = [
  'wall/paint-white',
  'wall/paint-cream',
  'wall/paint-sage',
  'wall/paint-terracotta',
  'wall/paint-navy',
  'wall/paint-charcoal',
  'wall/brick-white',
  'wall/brick-terracotta',
  'wall/wallpaper-stripe-sage',
  'wall/wallpaper-damask-cream',
  'wall/wallpaper-geo-navy',
  'wall/wallpaper-floral-blush',
];

const GROUPS: MaterialGroup[] = ['paint', 'brick', 'wallpaper'];

function lab(hex: string): [number, number, number] {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = [lin(1), lin(3), lin(5)] as [number, number, number];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

describe('wall material library', () => {
  it('offers at least 30 wall materials with unique keys', () => {
    expect(WALL_MATERIALS.length).toBeGreaterThanOrEqual(30);
    const keys = WALL_MATERIALS.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps the original keys, in their original order, at the start', () => {
    expect(WALL_MATERIALS.slice(0, ORIGINAL_WALL_KEYS.length).map((m) => m.key)).toEqual(
      ORIGINAL_WALL_KEYS,
    );
    for (const key of ORIGINAL_WALL_KEYS) expect(materialByKey(key).key).toBe(key);
  });

  it('does not collide with floor keys', () => {
    const floorKeys = new Set(FLOOR_MATERIALS.map((m) => m.key));
    expect(WALL_MATERIALS.filter((m) => floorKeys.has(m.key))).toEqual([]);
  });

  it('has a translated name in tr and en for every wall material', () => {
    for (const m of WALL_MATERIALS) {
      expect(tr.editor.materials, m.nameKey).toHaveProperty(m.nameKey);
      expect(en.editor.materials, m.nameKey).toHaveProperty(m.nameKey);
    }
  });

  it('keeps paint colours visually distinct (CIELAB distance)', () => {
    const paints = WALL_MATERIALS.filter((m) => m.group === 'paint');
    for (let i = 0; i < paints.length; i++)
      for (let j = i + 1; j < paints.length; j++) {
        const a = lab(paints[i]!.color);
        const b = lab(paints[j]!.color);
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        expect(distance, `${paints[i]!.key} vs ${paints[j]!.key}`).toBeGreaterThan(8);
      }
  });
});

describe('wallMaterialsInGroup', () => {
  it('groups the All view while preserving order within each category', () => {
    const sections = groupedWallMaterials();
    expect(sections.map((section) => section.group)).toEqual(GROUPS);
    for (const section of sections)
      expect(section.items.map((item) => item.key)).toEqual(
        WALL_MATERIALS.filter((item) => item.group === section.group).map((item) => item.key),
      );
    expect(sections.flatMap((section) => section.items).length).toBe(WALL_MATERIALS.length);
  });
  it('returns the whole library, in order, when no group is chosen', () => {
    expect(wallMaterialsInGroup()).toEqual(WALL_MATERIALS);
  });

  it('gives every wall material exactly one group, so the chips partition the library', () => {
    expect(WALL_MATERIALS.every((m) => m.group !== undefined)).toBe(true);
    const total = GROUPS.reduce((sum, g) => sum + wallMaterialsInGroup(g).length, 0);
    expect(total).toBe(WALL_MATERIALS.length);
  });

  it('only returns materials of the requested group', () => {
    for (const g of GROUPS) {
      const items = wallMaterialsInGroup(g);
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((m) => m.group === g)).toBe(true);
    }
  });

  it('matches the key prefix convention (wall/paint-*, wall/brick-*, wall/wallpaper-*)', () => {
    for (const m of WALL_MATERIALS) expect(m.key.startsWith(`wall/${m.group}-`)).toBe(true);
  });

  it('leaves floor materials ungrouped', () => {
    expect(FLOOR_MATERIALS.every((m) => m.group === undefined)).toBe(true);
  });
});

describe('ceiling material library', () => {
  it('offers 8 to 12 ceiling materials with unique keys that do not collide with floor or wall', () => {
    expect(CEILING_MATERIALS.length).toBeGreaterThanOrEqual(8);
    expect(CEILING_MATERIALS.length).toBeLessThanOrEqual(12);
    const others = new Set([...FLOOR_MATERIALS, ...WALL_MATERIALS].map((m) => m.key));
    const keys = CEILING_MATERIALS.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => k.startsWith('ceiling/') && !others.has(k))).toBe(true);
  });

  it('makes the default the warm white every ceiling had before it was selectable', () => {
    expect(DEFAULT_CEILING_KEY).toBe('ceiling/paint-warm-white');
    expect(materialByKey(DEFAULT_CEILING_KEY).color).toBe('#f2eee7');
    expect(materialByKey(DEFAULT_CEILING_KEY).roughness).toBe(0.95);
    expect(CEILING_MATERIALS[0]?.key).toBe(DEFAULT_CEILING_KEY);
  });

  it('is found by materialByKey, so its surface texture resolves like any other material', () => {
    for (const m of CEILING_MATERIALS) expect(materialByKey(m.key)).toBe(m);
  });

  it('has a translated name in tr and en for every ceiling material', () => {
    for (const m of CEILING_MATERIALS) {
      expect(tr.editor.materials, m.nameKey).toHaveProperty(m.nameKey);
      expect(en.editor.materials, m.nameKey).toHaveProperty(m.nameKey);
    }
  });

  it('keeps the plain paint colours distinguishable (CIELAB distance)', () => {
    const paints = CEILING_MATERIALS.filter((m) => m.surface.kind === 'paint');
    for (let i = 0; i < paints.length; i++)
      for (let j = i + 1; j < paints.length; j++) {
        const a = lab(paints[i]!.color);
        const b = lab(paints[j]!.color);
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        expect(distance, `${paints[i]!.key} vs ${paints[j]!.key}`).toBeGreaterThan(6);
      }
  });
});

describe('resolveCeilingKey', () => {
  it('falls back to the default when the scene has no ceiling', () => {
    expect(resolveCeilingKey(undefined)).toBe(DEFAULT_CEILING_KEY);
  });

  it('keeps a key the library knows', () => {
    expect(resolveCeilingKey('ceiling/wood-veneer')).toBe('ceiling/wood-veneer');
  });

  it('accepts new wall-library ceiling choices', () => {
    expect(resolveCeilingKey('wall/paint-sage')).toBe('wall/paint-sage');
    expect(materialByKey(resolveCeilingKey('wall/paint-sage')).color).toBe('#b9c4b1');
  });

  it('preserves every saved ceiling key with its exact visual definition', () => {
    for (const legacy of CEILING_MATERIALS) {
      expect(materialByKey(resolveCeilingKey(legacy.key))).toBe(legacy);
    }
  });

  it('falls back to the default for an unknown key or a floor key', () => {
    expect(resolveCeilingKey('ceiling/does-not-exist')).toBe(DEFAULT_CEILING_KEY);
    expect(resolveCeilingKey('floor/oak-light')).toBe(DEFAULT_CEILING_KEY);
  });
});

describe('cabinet materials (CV3-02 §7)', () => {
  it('defines every engine key, and only those; wood keys alone carry a grain', () => {
    const keys = [...Object.values(CABINET_MATERIAL_KEYS).flat(), ...WORKTOP_MATERIAL_KEYS];
    expect(Object.keys(CABINET_MATERIALS).sort()).toEqual([...keys].sort());
    const grained = keys.filter((key) => CABINET_MATERIALS[key].grain);
    expect(grained.sort()).toEqual([
      'carcass.oak-light',
      'front.oak-dark',
      'front.oak-grey',
      'front.oak-light',
      'front.walnut',
      'worktop.oak',
      'worktop.oak-solid',
    ]);
    for (const slot of MATERIAL_SLOTS) expect(CABINET_MATERIAL_KEYS[slot]).toContain(CABINET_SLOT_DEFAULTS[slot]);
  });

  it('a slot resolves its known key, else the option colour, else the slot default', () => {
    expect(cabinetLookOf('front', { materialKey: 'front.walnut', colourHex: '#000000' })).toEqual({ key: 'front.walnut', def: CABINET_MATERIALS['front.walnut'] });
    // Unknown key (a newer line entry this build does not know): its own colour on the slot default's surface.
    expect(cabinetLookOf('front', { materialKey: 'front.cherry', colourHex: '#8a3324' })).toEqual({
      key: null,
      def: { ...CABINET_MATERIALS['front.white-matt'], color: '#8a3324' },
    });
    // A key of another slot is not drawable here (a front key never paints a carcass).
    expect(cabinetLookOf('carcass', { materialKey: 'front.walnut' })).toEqual({ key: 'carcass.white', def: CABINET_MATERIALS['carcass.white'] });
    expect(cabinetLookOf('handle')).toEqual({ key: 'handle.bar-steel', def: CABINET_MATERIALS['handle.bar-steel'] });
    // CV3-04 §5: the run worktop has its own keys and default.
    expect(cabinetLookOf('worktop', { materialKey: 'worktop.oak' })).toEqual({ key: 'worktop.oak', def: CABINET_MATERIALS['worktop.oak'] });
    expect(cabinetLookOf('worktop', { materialKey: 'front.walnut' })).toEqual({ key: 'worktop.white-stone', def: CABINET_MATERIALS['worktop.white-stone'] });
  });

  it('no key is metallic: without an environment map metalness only removes diffuse light (review 1)', () => {
    // The editor's lights reach a cabinet face only as diffuse light; a metalness m keeps (1 − m) of it, so steel at 0.5
    // rendered #28 grey. Every key keeps its full colour as diffuse albedo.
    for (const [key, def] of Object.entries(CABINET_MATERIALS)) expect(def.metalness ?? 0, key).toBe(0);
    expect(CABINET_MATERIALS['handle.bar-steel'].color).toBe('#a7a9ac');
  });
});

describe('cabinet finish classes (CV3-09r-1)', () => {
  it('every catalogue key has a finish: hardware metal, glass glass, grain wood, the rest by roughness', () => {
    const finish = (key: keyof typeof CABINET_MATERIALS) => CABINET_MATERIALS[key].finish;
    expect(finish('handle.bar-steel')).toBe('brushed');
    expect(finish('handle.gola')).toBe('brushed');
    expect(finish('metal.black')).toBe('metal');
    expect(finish('glass.clear')).toBe('glass');
    expect(finish('front.walnut')).toBe('wood');
    expect(finish('worktop.oak')).toBe('wood');
    expect(finish('front.white-gloss')).toBe('gloss');
    expect(finish('front.lake-gloss-anthracite')).toBe('gloss');
    expect(finish('front.lake-navy-deep')).toBe('satin');
    expect(finish('front.lake-black-matt')).toBe('matte');
    for (const [key, def] of Object.entries(CABINET_MATERIALS)) expect(def.finish, key).toBe(cabinetFinishOf(key, { ...def, finish: undefined }));
  });

  it('a custom colour keeps the finish of its slot default', () => {
    expect(cabinetLookOf('handle', { colourHex: '#ff0000' }).def.finish).toBe('brushed');
    expect(cabinetLookOf('front', { colourHex: '#ff0000' }).def.finish).toBe('matte');
  });

  it('only the metal classes override metalness; the strengths are sane (0 < env <= 1)', () => {
    for (const [name, look] of Object.entries(CABINET_FINISH_LOOKS)) {
      expect(look.envIntensity, name).toBeGreaterThan(0);
      expect(look.envIntensity, name).toBeLessThanOrEqual(1);
      expect(look.metalness !== undefined, name).toBe(name === 'metal' || name === 'brushed' || name === 'mirror');
    }
  });
});
