import type { AnchorType, FixtureType } from '../../src/generated/prisma/client';

/** M8-20: create-only defaults shared by fresh seeds and the data migration. */
export const CATEGORY_PLACEMENT_RULES: {
  slug: string;
  defaultAnchor: AnchorType;
  defaultFixture: FixtureType;
  allowedAnchors: AnchorType[];
}[] = [
  {
    slug: 'buzdolabi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'bulasik-makinesi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'camasir-makinesi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'su-sebili',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'firin',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR', 'WALL'],
  },
  {
    slug: 'ocak',
    defaultAnchor: 'SURFACE',
    defaultFixture: 'NONE',
    allowedAnchors: ['SURFACE'],
  },
  {
    slug: 'davlumbaz',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL', 'CEILING'],
  },
  {
    slug: 'kurutma-makinesi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR', 'SURFACE'],
  },
  {
    slug: 'mikrodalga',
    defaultAnchor: 'SURFACE',
    defaultFixture: 'NONE',
    allowedAnchors: ['SURFACE', 'WALL'],
  },
  {
    slug: 'klima',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL', 'CEILING', 'FLOOR'],
  },
  {
    slug: 'petek',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL'],
  },
  {
    slug: 'kombi',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL'],
  },
  {
    slug: 'termosifon',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL'],
  },
  {
    slug: 'havlupan',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL'],
  },
  {
    slug: 'aynali-dolap',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL'],
  },
  {
    slug: 'tavan-vantilatoru',
    defaultAnchor: 'CEILING',
    defaultFixture: 'NONE',
    allowedAnchors: ['CEILING'],
  },
  {
    slug: 'lavabo-dolabi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR', 'WALL'],
  },
  {
    slug: 'klozet',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR', 'WALL'],
  },
  {
    slug: 'dusakabin',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'batarya',
    defaultAnchor: 'SURFACE',
    defaultFixture: 'NONE',
    allowedAnchors: ['SURFACE', 'WALL'],
  },
  {
    slug: 'plafonyer',
    defaultAnchor: 'CEILING',
    defaultFixture: 'CHANDELIER',
    allowedAnchors: ['CEILING'],
  },
  {
    slug: 'ray-spot',
    defaultAnchor: 'CEILING',
    defaultFixture: 'SPOT',
    allowedAnchors: ['CEILING'],
  },
  {
    slug: 'stor',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL'],
  },
  {
    slug: 'kornis',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL', 'CEILING'],
  },
  {
    slug: 'televizyon',
    defaultAnchor: 'WALL',
    defaultFixture: 'NONE',
    allowedAnchors: ['WALL', 'SURFACE'],
  },
  {
    slug: 'bitki',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR', 'SURFACE'],
  },
  {
    slug: 'puf',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'tabure',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'tv-unitesi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'konsol-dresuar',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'sifonyer',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'vitrin',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'ayakkabilik-portmanto',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR', 'WALL'],
  },
  {
    slug: 'calisma-masasi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'calisma-koltugu',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'cocuk-karyolasi',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'ranza',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'besik',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
  {
    slug: 'kuvet',
    defaultAnchor: 'FLOOR',
    defaultFixture: 'NONE',
    allowedAnchors: ['FLOOR'],
  },
];
