import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIG_MODULE_CATEGORY_SLUG } from '@keyif/scene-schema';
import { DETECTOR_CLASSES, DETECTOR_CLASS_CATEGORY_OVERRIDE, detectorClassCategory } from '../capture/detectorClasses';

// Every catalogue slug a detector class resolves to must be a real, non-hidden category of the tree on main.
// Nothing is hard-coded as trusted: the tree comes from the canonical seed and the frozen CV2-22 tree, and hidden
// categories are derived from the retired-category migration and the reserved configurable-module leaf (a hidden
// ancestor hides the subtree). This reads the repo seed files, not a migrated database, and ignores the thin-category
// gating (CATALOG_GATED_SLUGS), which only delays visibility until a category holds products.
const repo = resolve(__dirname, '../../../..');
const read = (path: string) => readFileSync(resolve(repo, path), 'utf8');
type Row = { slug: string; parentSlug: string | null };
const seed = (JSON.parse(read('seed/catalog.json')) as { categories: Row[] }).categories;
const cv222 = (JSON.parse(read('apps/api/prisma/seed/catalog-cv222-tree-v1.json')) as { categories: Row[] }).categories;
const tree = new Map([...seed, ...cv222].map((c) => [c.slug, c]));
const parents = new Set([...tree.values()].map((c) => c.parentSlug).filter((p): p is string => p !== null));

const migrations = resolve(repo, 'apps/api/prisma/migrations');
const hidden = new Set<string>([CONFIG_MODULE_CATEGORY_SLUG]);
for (const dir of readdirSync(migrations)) {
  let sql: string;
  try { sql = readFileSync(resolve(migrations, dir, 'migration.sql'), 'utf8'); } catch { continue; }
  for (const m of sql.matchAll(/UPDATE categories SET status = 'HIDDEN' WHERE slug IN \(([^)]*)\)/g)) {
    for (const slug of m[1]!.matchAll(/'([a-z0-9-]+)'/g)) hidden.add(slug[1]!);
  }
}

describe('detector class to catalogue slug', () => {
  const resolved = Object.keys(DETECTOR_CLASSES).map((cls) => [cls, detectorClassCategory(cls)] as const).filter((pair): pair is readonly [string, string] => pair[1] !== undefined);

  it('derives the hidden set from data (it contains the retired leaves and the module leaf)', () => {
    expect(['mobilya', 'masa-sandalye', 'calisma-odasi', 'mutfak-modulu'].filter((slug) => !hidden.has(slug))).toEqual([]);
  });

  it('resolves to an existing, visible category for every class that has one', () => {
    expect(resolved.length).toBeGreaterThan(40);
    expect(resolved.filter(([, slug]) => !tree.has(slug)).map(([cls, slug]) => `${cls} -> ${slug} (not in the tree)`)).toEqual([]);
    expect(resolved.filter(([, slug]) => hidden.has(slug)).map(([cls, slug]) => `${cls} -> ${slug} (hidden)`)).toEqual([]);
  });

  it('keeps every class-level override pointing at an existing, visible leaf of a known class', () => {
    const entries = Object.entries(DETECTOR_CLASS_CATEGORY_OVERRIDE);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter(([cls]) => !DETECTOR_CLASSES[cls]).map(([cls]) => cls)).toEqual([]);
    expect(entries.filter(([, slug]) => !tree.has(slug) || parents.has(slug) || hidden.has(slug)).map(([cls, slug]) => `${cls} -> ${slug}`)).toEqual([]);
  });

  it('has no hidden ancestor for any resolved slug (a hidden parent hides its subtree)', () => {
    const bad: string[] = [];
    for (const [cls, slug] of resolved) {
      for (let at: string | null | undefined = slug; at; at = tree.get(at)?.parentSlug) if (hidden.has(at)) bad.push(`${cls} -> ${slug} under ${at}`);
    }
    expect(bad).toEqual([]);
  });

  it('pins the full class to slug map, so any table change is a deliberate edit', () => {
    expect(Object.fromEntries(Object.keys(DETECTOR_CLASSES).map((cls) => [cls, detectorClassCategory(cls) ?? null]))).toEqual({
    refrigerator: 'buzdolabi',
    hob: 'ocak',
    dishwasher: 'bulasik-makinesi',
    washing_machine: 'camasir-makinesi',
    air_conditioner: 'klima',
    pendant_light: 'avize-sarkit',
    surface_spotlight: 'spot',
    led_panel: 'plafonyer',
    table_lamp: 'masa-lambasi',
    mirror: 'ayna',
    rug: 'hali',
    tv_unit: 'tv-unitesi',
    radiator: 'petek',
    sofa: 'kanepe',
    chair: 'sandalye',
    table: 'masalar',
    wardrobe: 'gardirop',
    cabinet: 'dolap',
    bathtub: 'kuvet',
    combi_boiler: 'kombi',
    ceiling_fan: 'tavan-vantilatoru',
    heater: null,
    coat_rack: 'ayakkabilik-portmanto',
    small_appliance: 'kucuk-ev-aleti',
    oven: 'firin',
    range_hood: 'davlumbaz',
    microwave: 'mikrodalga',
    dryer: 'kurutma-makinesi',
    chandelier: 'avize-sarkit',
    spotlight: 'spot',
    track_light: 'ray-spot',
    floor_lamp: 'lambader',
    painting_frame: 'tablo',
    curtain: 'perde',
    potted_plant: 'bitki',
    television: 'televizyon',
    water_dispenser: 'su-sebili',
    armchair: 'koltuk',
    stool: 'tabure',
    bed: 'yatak',
    shelf: 'kitaplik',
    toilet: 'klozet',
    shower: 'dusakabin',
    water_heater: 'termosifon',
    fan: 'vantilator',
    freezer: 'buzdolabi',
    room_divider: 'dekorasyon',
    glass_door: 'kapi',
    kitchen_units: 'mutfak-dolabi',
    sink: 'lavabo-dolabi',
    decoration: 'dekorasyon',
    tv_upper_module: 'tv-unitesi',
    skirting_board: null,
    security_camera: 'guvenlik-dedektor',
    cushion: 'kirlent',
    trash_can: 'kutu-sepet',
    box: 'kutu-sepet',
    vacuum_cleaner: 'supurge',
    air_cooler: 'iklimlendirme',
    robot_vacuum: 'supurge',
    smoke_detector: 'guvenlik-dedektor',
    wall_sconce: 'duvar-aplik',
    linear_light: 'plafonyer',
    troffer_light: 'plafonyer',
    ceiling_light: 'plafonyer'
    });
  });

  it('maps the owner-confirmed classes (catalogue owner answer 2026-11-14)', () => {
    expect(Object.fromEntries(['cushion', 'box', 'trash_can', 'vacuum_cleaner', 'robot_vacuum', 'security_camera', 'smoke_detector', 'kitchen_units'].map((cls) => [cls, detectorClassCategory(cls)]))).toEqual({
      cushion: 'kirlent',
      box: 'kutu-sepet', trash_can: 'kutu-sepet',
      vacuum_cleaner: 'supurge', robot_vacuum: 'supurge',
      security_camera: 'guvenlik-dedektor', smoke_detector: 'guvenlik-dedektor',
      kitchen_units: 'mutfak-dolabi',
    });
  });

  it('never resolves to yastik (the bed sleeping-pillow leaf) or the hidden mutfak-modulu', () => {
    expect(resolved.filter(([, slug]) => slug === 'yastik' || slug === 'mutfak-modulu')).toEqual([]);
  });

  it('has no slug for an unmapped or unknown class', () => {
    expect(detectorClassCategory('not_a_class')).toBeUndefined();
    expect(detectorClassCategory('skirting_board')).toBeUndefined();
  });
});
