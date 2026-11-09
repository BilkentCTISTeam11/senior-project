import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import {
  bindDoors,
  bindWindows,
  floorChoice,
  lightnessOfRgb,
  loadDoorProducts,
  loadWindowProducts,
  suggestFloors,
  withFloor,
  withOpeningProduct,
  type DoorProduct,
  type SurfaceProduct,
} from './finishes';
import { buildWithBlockLoop } from './cli';
import type { ApiLike } from './kitchen';
import type { TrialPlan } from './trial-scene';

const ROOM_ID = '00000000-0000-4000-8000-0000000000aa';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const opening = (id: string, type: 'DOOR' | 'WINDOW', width: number, height: number, wallIndex = 0, offset = 1) => ({
  id, type, wallIndex, offset, width, height, sillHeight: type === 'WINDOW' ? 0.9 : 0,
});
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [[0, 0], [8, 0], [8, 5], [0, 5]],
  ceilingHeight: 2.7,
  openings: [
    opening('balcony', 'DOOR', 1.34, 2.33, 0, 5),
    opening('hall', 'DOOR', 0.9, 2.12, 1, 1),
    opening('narrow', 'DOOR', 0.69, 2.28, 2, 1),
    opening('win', 'WINDOW', 1.38, 1.38, 0, 1),
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const scene = (over: Record<string, unknown> = {}) =>
  SceneDocumentSchema.parse({ schemaVersion: 1, roomId: ROOM_ID, items: [], ...over });

const door = (n: number, slug: string, width: number, over: Partial<DoorProduct> = {}): DoorProduct => ({
  id: uuid(n),
  slug,
  name: slug,
  width,
  height: 2.106,
  available: true,
  asset: { glbUrl: 'https://a/d.glb' },
  opening: { openingType: 'DOOR', operation: 'SINGLE_LEAF', clearWidth: width - 0.174, clearHeight: 2.019 },
  ...over,
});
const FAMILY = [
  door(1, 'amerikan-panel-76', 0.916),
  door(2, 'amerikan-panel-86', 1.016),
  door(3, 'amerikan-panel-96', 1.116),
];
const OTHER = door(4, 'camli-ic-kapi', 0.9);

describe('bindDoors', () => {
  const rows = (products: DoorProduct[], options = {}, s = scene()) => bindDoors(room, s, products, options);

  it('only looks at DOOR openings and never at windows', () => {
    const out = rows(FAMILY);
    expect(out.rows.map((r) => r.openingId)).toEqual(['balcony', 'hall', 'narrow']);
  });

  it('binds a door that fits within 5 cm, picks the nearest clear width, and keeps the finish style/colour', () => {
    // hall opening 0.90 x 2.12: all three widths are fitted by height; 0.916 (clear 0.742) vs 1.016 (clear 0.842) vs 1.116
    // (clear 0.942): only 0.916 is inside the 5 cm width tolerance.
    const s = scene({ openings: [{ openingId: 'hall', style: 'PANEL', color: 'white' }] });
    const out = rows(FAMILY, {}, s);
    const hall = out.rows.find((r) => r.openingId === 'hall')!;
    expect(hall).toMatchObject({ status: 'bound', slug: 'amerikan-panel-76' });
    expect(out.scene.openings).toEqual([
      { openingId: 'hall', style: 'PANEL', color: 'white', productId: uuid(1) },
    ]);
    expect(SceneDocumentSchema.safeParse(out.scene).success).toBe(true);
  });

  it('ranks by the outer width/height deltas, not by clear width: the nearest outer size wins', () => {
    const mid = { ...room, openings: [opening('o', 'DOOR', 0.93, 2.12)] };
    // tolerance 20 cm: all three fit; outer widths .916/1.016/1.116 -> the 76 is nearest (|dW| .014 vs .086 vs .186). By clear
    // width (.742/.842/.942) the 96 would have won, which is not how the editor's fit works.
    const out = bindDoors(RoomDocumentSchema.parse(mid), scene(), FAMILY, { tolerance: 0.2 });
    expect(out.rows[0]).toMatchObject({ status: 'bound', slug: 'amerikan-panel-76', fit: 'FIT' });
  });

  it('prefers an EXACT size, then the smallest |dW|+|dH| (height counts too)', () => {
    const r = RoomDocumentSchema.parse({ ...room, openings: [opening('o', 'DOOR', 0.9, 2.12)] });
    const wide = door(21, 'amerikan-panel-a', 0.9, { height: 2.2 }); // dW 0, dH +.08 -> gap .08
    const tall = door(22, 'amerikan-panel-b', 0.93, { height: 2.12 }); // dW +.03, dH 0 -> gap .03
    const exact = door(23, 'amerikan-panel-c', 0.9, { height: 2.12 }); // EXACT
    const byGap = bindDoors(r, scene(), [wide, tall], { tolerance: 0.1 });
    expect(byGap.rows[0]).toMatchObject({ status: 'bound', slug: 'amerikan-panel-b', fit: 'FIT' });
    expect(byGap.rows[0]!.dWidth).toBeCloseTo(0.03, 6);
    expect(byGap.rows[0]!.dHeight).toBeCloseTo(0, 6);
    const withExact = bindDoors(r, scene(), [wide, tall, exact], { tolerance: 0.1 });
    expect(withExact.rows[0]).toMatchObject({ status: 'bound', slug: 'amerikan-panel-c', fit: 'EXACT' });
    expect(withExact.rows[0]!.reason).not.toMatch(/resize/);
  });

  it('reports dW/dH and needsSwing, and says the editor resizes on any difference over 1 mm', () => {
    const hall = rows(FAMILY).rows.find((r) => r.openingId === 'hall')!;
    expect(hall).toMatchObject({ status: 'bound', fit: 'FIT', needsSwing: true }); // the fixture opening has swing NONE
    expect(hall.dWidth).toBeCloseTo(0.016, 6);
    expect(hall.dHeight).toBeCloseTo(-0.014, 6);
    expect(hall.reason).toMatch(/dW \+2 \/ dH -1 cm/);
    expect(hall.reason).toMatch(/needs a swing side/);
    expect(hall.reason).toMatch(/editor would resize the opening to the product, the trial keeps its size/);
  });

  it('skips a door the editor would only fill by resizing the room opening, saying so', () => {
    const narrow = rows(FAMILY).rows.find((r) => r.openingId === 'narrow')!;
    expect(narrow.status).toBe('skipped');
    expect(narrow.reason).toMatch(/within 5 cm \(outer width and height\) of the 69x228 cm opening/);
    expect(narrow.reason).toMatch(/editor would resize the room opening to the product/);
    expect(narrow.dWidth).toBeCloseTo(0.226, 6);
    expect(narrow.reason).toMatch(/never edits the shared room/);
  });

  it('skips a double door (>= 1.2 m): no single-leaf product is offered for it', () => {
    const balcony = rows(FAMILY).rows.find((r) => r.openingId === 'balcony')!;
    expect(balcony).toMatchObject({ status: 'skipped' });
    expect(balcony.reason).toMatch(/double door opening \(134x233 cm\): no DOUBLE_LEAF/);
    // ... and a double-leaf product of a fitting size is used
    const pair = door(9, 'amerikan-panel-cift', 1.34, {
      height: 2.33,
      opening: { openingType: 'DOOR', operation: 'DOUBLE_LEAF', clearWidth: 1.2 },
    });
    expect(rows([...FAMILY, pair]).rows.find((r) => r.openingId === 'balcony')).toMatchObject({
      status: 'bound',
      slug: 'amerikan-panel-cift',
    });
  });

  it('honours --door-style, ignores windows products, unavailable and model-less doors', () => {
    const win = door(5, 'amerikan-panel-win', 0.9, { opening: { openingType: 'WINDOW', operation: 'FIXED' } });
    const gone = door(6, 'amerikan-panel-gone', 0.9, { available: false });
    const unknown = door(10, 'amerikan-panel-unknown', 0.9, { available: undefined }); // not `true`: never offered
    const noModel = door(7, 'amerikan-panel-nomodel', 0.9, { asset: null });
    const out = rows([OTHER, win, gone, unknown, noModel]);
    expect(out.rows.every((r) => r.status === 'skipped')).toBe(true);
    expect(out.rows[1]!.reason).toMatch(/no available 3D SINGLE_LEAF door product with "amerikan-panel"/);
    const glass = bindDoors(room, scene(), [OTHER], { style: 'camli', tolerance: 0.2 });
    expect(glass.rows.find((r) => r.openingId === 'hall')).toMatchObject({ status: 'bound', slug: 'camli-ic-kapi' });
  });

  describe('balcony doors (--balcony-door-style)', () => {
    const balcony = (n: number, width: number, over: Partial<DoorProduct> = {}) =>
      door(n, `pvc-balkon-kapisi-beyaz-${Math.round(width * 100)}-220-cm-x${n}`, width, { height: 2.22, ...over });
    const B80 = balcony(61, 0.8);
    const B90 = balcony(62, 0.9);

    it('are not offered by default (style amerikan-panel keeps its behaviour)', () => {
      const out = rows([...FAMILY, B80, B90], { tolerance: 0.2 });
      expect(out.rows.find((r) => r.openingId === 'hall')!.slug).toBe('amerikan-panel-76');
      expect(out.rows.find((r) => r.openingId === 'balcony')!.reason).toMatch(/no DOUBLE_LEAF/);
    });

    it('are offered with a balcony style, for any leaf count, ranked with the others by fit', () => {
      const wide = RoomDocumentSchema.parse({ ...room, openings: [opening('bal', 'DOOR', 0.9, 2.22, 0, 5)] });
      const out = bindDoors(wide, scene(), [...FAMILY, B80, B90], { balconyStyle: 'beyaz', tolerance: 0.05 });
      expect(out.rows[0]).toMatchObject({ status: 'bound', slug: B90.slug, fit: 'EXACT' });
      expect(out.scene.openings).toEqual([{ openingId: 'bal', productId: B90.id }]);
    });

    it('rank a regular door that fits before a balcony door, which stays the fallback', () => {
      const r = RoomDocumentSchema.parse({ ...room, openings: [opening('h', 'DOOR', 0.9, 2.12, 0, 1)] });
      const out = bindDoors(r, scene(), [B90, ...FAMILY], { balconyStyle: 'beyaz', tolerance: 0.1 });
      expect(out.rows[0]!.slug).toBe('amerikan-panel-76'); // dW +1.6 / dH -1.4 cm beats the balcony door's dH +10
      const only = bindDoors(r, scene(), [B90], { balconyStyle: 'beyaz', tolerance: 0.1 });
      expect(only.rows[0]!.reason).toMatch(/BALCONY door product/);
    });

    it('skip the 134x233 balcony opening with the size the editor would resize it to', () => {
      const out = rows([B80, B90], { style: 'no-match', balconyStyle: 'beyaz', tolerance: 0.13 });
      const bal = out.rows.find((r) => r.openingId === 'balcony')!;
      expect(bal.status).toBe('skipped');
      expect(bal.reason).toMatch(/nearest is pvc-balkon-kapisi-beyaz-90-220-cm-x62 90x222 cm \(off by -44\/-11 cm\)/);
      expect(bal.dWidth).toBeCloseTo(-0.44, 6);
    });

    it('--door-style balkon also reaches them, and the balcony style must match the slug', () => {
      const wide = RoomDocumentSchema.parse({ ...room, openings: [opening('bal', 'DOOR', 1.34, 2.22, 0, 5)] });
      const big = balcony(63, 1.34);
      expect(bindDoors(wide, scene(), [big], { style: 'balkon' }).rows[0]).toMatchObject({ status: 'bound', slug: big.slug });
      expect(bindDoors(wide, scene(), [big], { style: 'zzz', balconyStyle: 'antrasit' }).rows[0]!.status).toBe('skipped');
    });
  });

  it('keeps a door the design already has a product on', () => {
    const s = scene({ openings: [{ openingId: 'hall', productId: uuid(99) }] });
    const hall = rows(FAMILY, {}, s).rows.find((r) => r.openingId === 'hall')!;
    expect(hall.reason).toMatch(/already has a door product/);
  });

  it('withOpeningProduct replaces the product of an existing finish', () => {
    const s = scene({ openings: [{ openingId: 'a', productId: uuid(1), variantId: uuid(2), color: 'oak' }] });
    expect(withOpeningProduct(s, 'a', { productId: uuid(3) }).openings).toEqual([
      { openingId: 'a', color: 'oak', productId: uuid(3) },
    ]);
  });
});

describe('floor', () => {
  const parquet: SurfaceProduct = {
    id: uuid(50),
    slug: 'parke-acik',
    name: 'Parke',
    kind: 'SURFACE',
    available: true,
    surface: { targets: ['FLOOR'], colorMapUrl: 'http://x/a.webp' },
    variants: [
      { id: uuid(51), name: 'Gri Yıkama', type: 'MATERIAL', value: '#d0c8be', available: true },
      { id: uuid(52), name: 'Koyu', type: 'MATERIAL', value: '#202020', available: true },
      { id: uuid(53), name: 'Gri Eski', type: 'MATERIAL', value: '#808080', available: false },
      { id: uuid(54), name: 'Gri Açık', type: 'MATERIAL', value: '#c0c0c0', available: true },
    ],
  };

  it('sets the floor like the editor: the old library key stays as the fallback, the product id is added', () => {
    const choice = floorChoice({ key: 'floor/oak-light' }, parquet);
    expect(choice.ref).toEqual({ key: 'floor/oak-light', productId: uuid(50) });
    const next = withFloor(scene(), choice.ref);
    expect(next.floor).toEqual({ key: 'floor/oak-light', productId: uuid(50) });
    expect(SceneDocumentSchema.safeParse(next).success).toBe(true);
  });

  it('adds the variant by name substring, and refuses an unavailable or ambiguous one', () => {
    expect(floorChoice({ key: 'floor/oak-light' }, parquet, 'gri y').ref.variantId).toBe(uuid(51));
    expect(() => floorChoice({ key: 'k' }, parquet, 'gri')).toThrow(/matches 2/);
    expect(() => floorChoice({ key: 'k' }, parquet, 'eski')).toThrow(/matches 0/); // unavailable variants are not offered
    const noFlag = { ...parquet, variants: [{ id: uuid(70), name: 'Sessiz', type: 'MATERIAL', value: '#fff' }] };
    expect(() => floorChoice({ key: 'k' }, noFlag, 'sessiz')).toThrow(/matches 0/); // variant `available` must be true
  });

  it('refuses what the editor would not offer for a floor', () => {
    expect(() => floorChoice({ key: 'k' }, { ...parquet, kind: 'OBJECT' })).toThrow(/not an available floor surface/);
    expect(() => floorChoice({ key: 'k' }, { ...parquet, available: false })).toThrow(/not an available floor/);
    const { available: _a, ...unknown } = parquet; // `available` absent is not available
    expect(() => floorChoice({ key: 'k' }, unknown)).toThrow(/not an available floor/);
    expect(() =>
      floorChoice({ key: 'k' }, { ...parquet, surface: { targets: ['WALL'] } }),
    ).toThrow(/not an available floor/);
  });

  it('lightness: Rec. 709 weights on sRGB', () => {
    expect(lightnessOfRgb(255, 255, 255)).toEqual({ l: 100, hex: '#ffffff' });
    expect(lightnessOfRgb(0, 0, 0)).toEqual({ l: 0, hex: '#000000' });
    expect(lightnessOfRgb(208, 200, 190).l).toBeGreaterThan(77);
  });

  it('suggests the local parke products and their variants, lightest first, unmeasured last', async () => {
    const api: ApiLike = {
      async call<T>(_m: string, path: string) {
        if (path.startsWith('/products?'))
          return { items: [{ id: parquet.id }, { id: uuid(60) }], total: 2 } as T;
        return [
          parquet,
          { id: uuid(60), slug: 'zz', name: 'ZZ', kind: 'SURFACE', available: true, surface: { targets: ['FLOOR'], colorMapUrl: 'http://x/b.webp' } },
        ] as T;
      },
    };
    const colours: Record<string, number> = { '#d0c8be': 79, '#c0c0c0': 75, '#202020': 12, 'http://x/a.webp': 55 };
    const out = await suggestFloors(api, async (url) =>
      url in colours ? { l: colours[url]!, hex: '#000000' } : null,
    );
    expect(out.map((o) => [o.slug, o.variant, o.lightness?.l ?? null])).toEqual([
      ['parke-acik', 'Gri Yıkama', 79],
      ['parke-acik', 'Gri Açık', 75],
      ['parke-acik', null, 55],
      ['parke-acik', 'Koyu', 12],
      ['zz', null, null],
    ]);
  });
});

const win = (n: number, op: 'FIXED' | 'TILT_TURN' | 'DOUBLE_LEAF', w: number, h: number, colour = 'beyaz', over: Partial<DoorProduct> = {}): DoorProduct => ({
  id: uuid(n),
  slug: `pvc-pencere-${op.toLowerCase()}-${colour}-${Math.round(w * 100)}-${Math.round(h * 100)}`,
  name: `win ${n}`,
  width: w,
  height: h + 0.02,
  available: true,
  asset: { glbUrl: 'https://a/w.glb' },
  opening: { openingType: 'WINDOW', operation: op, clearWidth: w, clearHeight: h, sillHeight: 0.9 },
  ...over,
});
const WINDOWS = [
  win(101, 'FIXED', 0.6, 1.2), win(102, 'FIXED', 0.9, 1.2), win(103, 'FIXED', 1.2, 1.2),
  win(104, 'TILT_TURN', 0.6, 1.2), win(105, 'TILT_TURN', 0.9, 1.2), win(106, 'TILT_TURN', 0.9, 1.4),
  win(107, 'DOUBLE_LEAF', 1.2, 1.2), win(108, 'DOUBLE_LEAF', 1.5, 1.4), win(109, 'DOUBLE_LEAF', 1.8, 1.4),
  win(110, 'DOUBLE_LEAF', 1.5, 1.4, 'antrasit'),
];
const winRoom = (...os: ReturnType<typeof opening>[]) =>
  RoomDocumentSchema.parse({ ...room, openings: os.map((o) => ({ ...o, sillHeight: o.sillHeight })) });

describe('bindWindows', () => {
  it('only looks at WINDOW openings', () => {
    expect(bindWindows(room, scene(), WINDOWS).rows.map((r) => r.openingId)).toEqual(['win']);
  });

  it('a window wider than 1.2 m takes DOUBLE_LEAF first (best fit), keeps the scanned sill and reports the spec one', () => {
    const r = winRoom({ ...opening('w', 'WINDOW', 1.46, 1.42), sillHeight: 0.79 });
    const out = bindWindows(r, scene(), WINDOWS, { tolerance: 0.05 });
    expect(out.rows[0]).toMatchObject({ status: 'bound', slug: 'pvc-pencere-double_leaf-beyaz-150-140', fit: 'FIT', sillHeight: 0.79, specSillHeight: 0.9 });
    expect(out.rows[0]!.dWidth).toBeCloseTo(0.04, 6);
    expect(out.rows[0]!.dHeight).toBeCloseTo(0, 6);
    expect(out.rows[0]!.sillNote).toBe('sill 79 cm as scanned (kept), product spec 90 cm (the editor on this branch takes the spec sill, main keeps the opening\'s current one)');
    expect(out.scene.openings).toEqual([{ openingId: 'w', productId: uuid(108) }]);
  });

  it('a window of 1.2 m or less takes TILT_TURN first, then FIXED when no tilt-turn fits; EXACT beats a smaller gap', () => {
    const exact = bindWindows(winRoom({ ...opening('w', 'WINDOW', 0.9, 1.22), sillHeight: 0.9 }), scene(), WINDOWS, { tolerance: 0.05 });
    expect(exact.rows[0]).toMatchObject({ slug: 'pvc-pencere-tilt_turn-beyaz-90-120', fit: 'EXACT' });
    expect(exact.rows[0]!.sillNote).toMatch(/same as the product spec/);
    // 1.2 x 1.22: no tilt-turn within 5 cm -> the FIXED 120x120 (exactly 1.2 is not "wider than 1.2")
    const fixed = bindWindows(winRoom(opening('w', 'WINDOW', 1.2, 1.22)), scene(), WINDOWS, { tolerance: 0.05 });
    expect(fixed.rows[0]).toMatchObject({ status: 'bound', slug: 'pvc-pencere-fixed-beyaz-120-120', fit: 'EXACT' });
    // a wide window never takes TILT_TURN even when it is the closer size
    const wide = bindWindows(winRoom(opening('w', 'WINDOW', 1.25, 1.22)), scene(), [win(1, 'TILT_TURN', 1.25, 1.2)], { tolerance: 0.05 });
    expect(wide.rows[0]!.status).toBe('skipped');
  });

  it('prefers the operation tier over a closer size in a later tier', () => {
    // opening 1.3 x 1.22 (wide): DOUBLE_LEAF 120x120 is 10 cm off, FIXED would be nearer only if it existed; with tolerance 0.1 the tier wins
    const out = bindWindows(winRoom(opening('w', 'WINDOW', 1.3, 1.22)), scene(), [win(1, 'DOUBLE_LEAF', 1.2, 1.2), win(2, 'FIXED', 1.3, 1.2)], { tolerance: 0.1 });
    expect(out.rows[0]!.slug).toBe('pvc-pencere-double_leaf-beyaz-120-120');
  });

  it('filters by --window-style (default beyaz)', () => {
    const r = winRoom(opening('w', 'WINDOW', 1.5, 1.42));
    expect(bindWindows(r, scene(), WINDOWS).rows[0]!.slug).toContain('beyaz');
    expect(bindWindows(r, scene(), WINDOWS, { style: 'ANTRASIT' }).rows[0]!.slug).toContain('antrasit');
    expect(bindWindows(r, scene(), WINDOWS, { style: 'mese' }).rows[0]!.reason).toMatch(/no available 3D DOUBLE_LEAF\/FIXED window product with "mese"/);
  });

  it('skips a misfit with the size the editor would resize the opening to', () => {
    const r = winRoom({ ...opening('w', 'WINDOW', 1.38, 1.56), sillHeight: 0.79 });
    const out = bindWindows(r, scene(), WINDOWS, { tolerance: 0.13 });
    expect(out.rows[0]).toMatchObject({ status: 'skipped', fit: null, productId: null });
    expect(out.rows[0]!.reason).toMatch(/nearest is pvc-pencere-double_leaf-beyaz-150-140 150x142 cm \(off by \+12\/-14 cm\)/);
    expect(out.rows[0]!.reason).toMatch(/editor would resize the opening to 150x142 cm/);
    expect(out.rows[0]!.dWidth).toBeCloseTo(0.12, 6);
    expect(out.rows[0]!.sillNote).toMatch(/^sill 79 cm as scanned/);
    expect(out.scene.openings ?? []).toEqual([]);
  });

  it('ignores door products, unavailable and model-less windows; keeps a window that already has a product', () => {
    const r = winRoom(opening('w', 'WINDOW', 0.9, 1.22));
    const bad = [
      win(1, 'TILT_TURN', 0.9, 1.2, 'beyaz', { opening: { openingType: 'DOOR', operation: 'SINGLE_LEAF' } }),
      win(2, 'TILT_TURN', 0.9, 1.2, 'beyaz', { available: false }),
      win(3, 'TILT_TURN', 0.9, 1.2, 'beyaz', { asset: null }),
    ];
    expect(bindWindows(r, scene(), bad).rows[0]!.status).toBe('skipped');
    const kept = bindWindows(r, scene({ openings: [{ openingId: 'w', productId: uuid(99) }] }), WINDOWS);
    expect(kept.rows[0]!.reason).toMatch(/already has a window product/);
    expect(kept.scene.openings).toEqual([{ openingId: 'w', productId: uuid(99) }]);
  });
});

describe('loadWindowProducts', () => {
  it('lists category pencere with the picker filters and keeps only available WINDOW specs', async () => {
    const paths: string[] = [];
    const api: ApiLike = {
      async call<T>(_m: string, path: string) {
        paths.push(path);
        if (path.startsWith('/products?')) return { items: [{ id: WINDOWS[0]!.id, family: null }], total: 1 } as T;
        return [WINDOWS[0], door(1, 'amerikan-panel-x', 0.9)] as T;
      },
    };
    const out = await loadWindowProducts(api);
    expect(paths[0]).toMatch(/^\/products\?category=pencere&pageSize=60&page=1&kind=OBJECT&has3d=true$/);
    expect(out.map((p) => p.id)).toEqual([WINDOWS[0]!.id]);
  });
});

describe('loadDoorProducts', () => {
  const sizes = [door(31, 'amerikan-panel-76', 0.916), door(32, 'amerikan-panel-86', 1.016), door(33, 'amerikan-panel-96', 1.116)];
  const make = () => {
    const paths: string[] = [];
    const api: ApiLike = {
      async call<T>(_m: string, path: string) {
        paths.push(path);
        // the listing collapses the 3-size family to its first member and keeps the standalone door
        if (path.startsWith('/products?'))
          return {
            items: [
              { id: sizes[0]!.id, family: { id: 'fam', memberCount: 3 } },
              { id: OTHER.id, family: null },
            ],
            total: 2,
          } as T;
        if (path === `/products/${sizes[0]!.id}/family`)
          return { id: 'fam', axis: 'SIZE', members: sizes.map((p) => ({ productId: p.id })) } as T;
        if (path.startsWith('/products/batch')) {
          const ids = decodeURIComponent(path.split('ids=')[1]!).split(',');
          return [...sizes, OTHER, door(34, 'hidden', 1, { available: false }), door(35, 'x', 1, { opening: null })]
            .filter((p) => ids.includes(p.id)) as T;
        }
        throw new Error(`unexpected ${path}`);
      },
    };
    return { api, paths };
  };

  it('lists with the picker filters (kapi, kind=OBJECT, has3d=true)', async () => {
    const { api, paths } = make();
    await loadDoorProducts(api);
    expect(paths[0]).toMatch(/^\/products\?category=kapi&pageSize=60&page=1&kind=OBJECT&has3d=true$/);
  });

  it('expands each family card through /products/:id/family so every size sibling is reached', async () => {
    const { api, paths } = make();
    const out = await loadDoorProducts(api);
    expect(out.map((p) => p.slug).sort()).toEqual(
      ['amerikan-panel-76', 'amerikan-panel-86', 'amerikan-panel-96', 'camli-ic-kapi'],
    );
    expect(paths.filter((p) => p.endsWith('/family'))).toEqual([`/products/${sizes[0]!.id}/family`]); // not for the standalone door
    const batch = decodeURIComponent(paths.find((p) => p.startsWith('/products/batch'))!);
    expect(batch).toContain(sizes[2]!.id);
  });

  it('drops products that are not available or not DOOR openings', async () => {
    const { api } = make();
    const ids = (await loadDoorProducts(api)).map((p) => p.id);
    expect(ids).not.toContain(uuid(34));
    expect(ids).not.toContain(uuid(35));
  });
});

describe('buildWithBlockLoop with finishes', () => {
  it('applies doors and floor to the built scene and returns the door rows', async () => {
    const plan: TrialPlan = { version: 1, room_id: ROOM_ID, objects: [], groups: [] };
    const api: ApiLike = { call: async () => { throw new Error('no api'); } };
    const out = await buildWithBlockLoop(api, {
      designId: 'd',
      room,
      scene: scene(),
      plan,
      products: new Map(),
      exclude: new Set(),
      serverCheck: false,
      finishes: {
        doors: { products: FAMILY, style: 'amerikan-panel', tolerance: 0.05 },
        floor: floorChoice({ key: 'floor/oak-light' }, {
          id: uuid(50), slug: 'p', name: 'P', kind: 'SURFACE', available: true,
          surface: { targets: ['FLOOR'] },
        }),
      },
    });
    expect(out.doors).toHaveLength(3);
    expect(out.doors!.filter((d) => d.status === 'bound')).toHaveLength(1);
    expect(out.build.scene.floor).toEqual({ key: 'floor/oak-light', productId: uuid(50) });
    expect(out.build.scene.openings).toEqual([{ openingId: 'hall', productId: uuid(1) }]);
  });

  it('applies windows after doors and returns the window rows', async () => {
    const plan: TrialPlan = { version: 1, room_id: ROOM_ID, objects: [], groups: [] };
    const api: ApiLike = { call: async () => { throw new Error('no api'); } };
    const out = await buildWithBlockLoop(api, {
      designId: 'd', room, scene: scene(), plan, products: new Map(), exclude: new Set(), serverCheck: false,
      finishes: {
        doors: { products: FAMILY, style: 'amerikan-panel', tolerance: 0.05 },
        windows: { products: [win(201, 'FIXED', 1.4, 1.36)], style: 'beyaz', tolerance: 0.05 },
      },
    });
    expect(out.windows).toHaveLength(1);
    expect(out.windows![0]).toMatchObject({ status: 'bound', productId: uuid(201), fit: 'FIT' });
    expect(out.build.scene.openings).toEqual([
      { openingId: 'hall', productId: uuid(1) },
      { openingId: 'win', productId: uuid(201) },
    ]);
  });
});
