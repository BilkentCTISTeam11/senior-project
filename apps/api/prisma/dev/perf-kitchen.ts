/**
 * DEV ONLY — CV3-02 §10: the "CV3 perf — U mutfak" design for the 02b phone performance gate. A 4.0 × 3.2 m room with
 * 25 configured modules of the Renoda standard line on three walls in a U (17 floor modules, 8 wall units hung at the
 * default mount height), no kitchen runs (they arrive in 03). It is opened through the normal `/editor/:designId` URL.
 *
 * Called from the development seed (`prisma/seed.ts`) after the line seed; the scene builder is shared with the e2e test
 * that proves the design passes the server check. Designs belong to customer accounts (`@CustomerOnly`), so the design is
 * owned by a dedicated local END_USER (PERF_EMAIL) on the premium plan (25 placements exceed the free plan's 15), not by
 * the dev admin. Idempotent: the user, room and design are found by e-mail and name and reused.
 *
 * Opt-in (review finding 6): the step creates a known-credential account, so it runs only with CV3_PERF_SEED=1 and a
 * PERF_PASSWORD (no default, never printed), and only against a local `keyif_cv3*` database on localhost:5432.
 */
import { defaultWallMountHeight } from '@keyif/scene-engine';
import { emptyScene, SceneDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { AuditService } from '../../src/audit/audit.service';
import { hashPassword } from '../../src/auth/password';
import { AppConfigService } from '../../src/config/app-config.service';
import { validateEnv, type Env } from '../../src/config/env.schema';
import { ConfigLinesService } from '../../src/config-lines/config-lines.service';
import { stableJson } from '../../src/config-lines/seed/line-seed';
import { EntitlementsService } from '../../src/entitlements/entitlements.service';
import { type Prisma } from '../../src/generated/prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DesignsService } from '../../src/rooms/designs.service';
import { RoomsService } from '../../src/rooms/rooms.service';
import { captureConsentVersionProvider } from '../../src/users/consent';

export const PERF_LINE_SLUG = 'renoda-standart';
export const PERF_DESIGN_NAME = 'CV3 perf — U mutfak';
export const PERF_ROOM_NAME = 'CV3 perf — mutfak';
export const PERF_EMAIL = 'perf@keyif.local';
const PERF_PLAN = 'user_premium_monthly';
const CAPABILITIES: ReadonlySet<string> = new Set(['custom-furniture-v1']);

/** The room: walls 0 (z = 0, back), 1 (x = 4.0, right), 2 (z = 3.2, door), 3 (x = 0, left). */
export const PERF_ROOM = {
  name: PERF_ROOM_NAME,
  width: 4.0,
  depth: 3.2,
  ceilingHeight: 2.6,
  openings: [{ wallIndex: 2, type: 'DOOR' as const, width: 0.9, height: 2.05, sillHeight: 0, offset: 1.55, swing: 'INWARD_LEFT' as const }],
};

/** A seeded template as the builder needs it: its product, the revision new placements pin, the finishes it offers. */
export interface PerfTemplate {
  productId: string;
  currentRev: number;
  finishKinds: readonly string[];
}

type Wall = 0 | 1 | 3;
interface PerfModule {
  seedKey: string;
  wall: Wall;
  /** Start and end along the wall's run axis in mm (x for wall 0, z for walls 1 and 3). */
  from: number;
  width: number;
  height: number;
  depth: number;
  /** Wall units hang on `wall` (WALL anchor); corner units name the wall that sets their rotation. */
  hung?: boolean;
  options?: Record<string, string | number | boolean>;
  front?: string;
}

const W = 4000;
const BASE = { height: 860, depth: 600 };
const TALL = { height: 2170, depth: 600 };
const UPPER = { height: 720, depth: 350 };

/**
 * 25 modules, in mm. Floor: back wall L corner → drawers → sink → dishwasher → filler → blind corner (blind part right,
 * pulled 0.06 m off the right wall); left wall oven base, two door units, end panel; right wall (starting in front of
 * the blind part) a door unit, filler, end panel, tall oven, integrated fridge, tall cabinet, end panel. Wall units: two
 * wall corners, door units (one glass), a short unit, an open shelf, a wall filler.
 */
export const PERF_MODULES: readonly PerfModule[] = [
  { seedKey: 'l-kose-alt', wall: 0, from: 0, width: 900, height: 860, depth: 900 },
  { seedKey: 'cekmeceli-alt', wall: 0, from: 900, width: 600, ...BASE, options: { drawers: 4, drawerSplit: 'top-small' } },
  { seedKey: 'evye-alti', wall: 0, from: 1500, width: 800, ...BASE },
  { seedKey: 'bulasik-makinesi-kapagi', wall: 0, from: 2300, width: 600, ...BASE },
  { seedKey: 'alt-dolgu', wall: 0, from: 2900, width: 40, ...BASE },
  { seedKey: 'kor-kose-alt', wall: 0, from: 2940, width: 1000, ...BASE, options: { blindSide: 'R', hinge: 'L', shelves: 1 } },
  { seedKey: 'firin-alti', wall: 3, from: 900, width: 600, ...BASE, options: { drawers: 1 } },
  { seedKey: 'alt-dolap', wall: 3, from: 1500, width: 450, ...BASE, options: { hinge: 'R' } },
  { seedKey: 'alt-dolap', wall: 3, from: 1950, width: 800, ...BASE, options: { shelves: 2 } },
  { seedKey: 'yan-panel', wall: 3, from: 2750, width: 18, ...BASE },
  { seedKey: 'alt-dolap', wall: 1, from: 600, width: 600, ...BASE },
  { seedKey: 'alt-dolgu', wall: 1, from: 1200, width: 50, ...BASE },
  { seedKey: 'yan-panel', wall: 1, from: 1250, width: 18, ...TALL },
  { seedKey: 'firin-boy', wall: 1, from: 1268, width: 600, ...TALL, options: { drawers: 2 }, front: 'oak-light' },
  { seedKey: 'buzdolabi-boy', wall: 1, from: 1868, width: 600, ...TALL, options: { fridgeSplit: 820, hinge: 'R' }, front: 'oak-light' },
  { seedKey: 'boy-dolap', wall: 1, from: 2468, width: 500, ...TALL, options: { shelves: 4 }, front: 'oak-light' },
  { seedKey: 'yan-panel', wall: 1, from: 2968, width: 18, ...TALL },
  { seedKey: 'kose-ust', wall: 0, from: 0, width: 600, height: 720, depth: 600, hung: true },
  { seedKey: 'ust-dolap', wall: 0, from: 600, width: 600, ...UPPER, hung: true },
  { seedKey: 'ust-dolap-kisa', wall: 0, from: 1200, width: 800, height: 360, depth: 350, hung: true },
  { seedKey: 'acik-raf', wall: 0, from: 2000, width: 400, height: 360, depth: 350, hung: true },
  { seedKey: 'ust-dolap', wall: 0, from: 2400, width: 900, ...UPPER, hung: true, options: { glass: true, shelves: 2 } },
  { seedKey: 'ust-dolgu', wall: 0, from: 3300, width: 100, ...UPPER, hung: true },
  // The right wall corner hangs on wall 1 so its second leg runs along wall 0 (corner legs: A along X, B along −X).
  { seedKey: 'kose-ust', wall: 1, from: 0, width: 600, height: 720, depth: 600, hung: true },
  { seedKey: 'ust-dolap', wall: 3, from: 600, width: 600, ...UPPER, hung: true },
];

/** Rotation that turns a module's front (+Z) away from `wall` into the room (the engine's wall-normal convention). */
const ROTATION: Record<Wall, number> = { 0: 0, 1: -Math.PI / 2, 3: Math.PI / 2 };
const m = (mm: number) => Math.round(mm) / 1000;

/** Footprint centre (x, z) in metres: `from`/`width` along the wall, `depth` out from it. */
function centre(mod: PerfModule): { x: number; z: number } {
  const along = mod.from + mod.width / 2;
  // An L corner is `width` along its own wall and `depth` along the other: its footprint is square from the corner.
  const out = mod.depth / 2;
  switch (mod.wall) {
    case 0:
      return { x: m(along), z: m(out) };
    case 3:
      return { x: m(out), z: m(along) };
    case 1:
      // A corner unit on wall 1 starts at the back corner (z = 0); everything else runs along +z too.
      return { x: m(W - out), z: m(along) };
  }
}

/**
 * CV3-02b review 3c: one ceiling lamp over the middle of the room, so the gate is judged under a realistic interior
 * light (the shell blocks the sun; without a lamp every cabinet face is lit by the hemisphere fill alone). A seeded
 * pendant, on by default (no `lighting.fixtures` entry), its top at the ceiling. Absent from a database without the
 * dev catalogue: the design is then the 25 modules alone.
 */
export const PERF_LAMP_SLUG = 'ay-isigi-sarkit';
export interface PerfLamp {
  productId: string;
  assetVersion: number;
  height: number;
}

/** The design's scene for `roomId`: every module a valid config of its seeded template at its envelope size. */
export function buildPerfKitchenScene(roomId: string, templates: ReadonlyMap<string, PerfTemplate>, lamp?: PerfLamp | null): SceneDocument {
  const items: PlacedItem[] = PERF_MODULES.map((mod, i) => {
    const t = templates.get(mod.seedKey);
    if (!t) throw new Error(`perf kitchen: template "${mod.seedKey}" is not seeded`);
    const finishes: Record<string, string> = {};
    if (t.finishKinds.includes('frontFinish')) finishes.frontFinish = mod.front ?? (mod.hung ? 'white-matt' : 'anthracite-matt');
    if (t.finishKinds.includes('handle')) finishes.handle = 'bar-steel';
    if (t.finishKinds.includes('carcass')) finishes.carcass = 'white';
    const { x, z } = centre(mod);
    const height = m(mod.height);
    return {
      id: `perf-${String(i + 1).padStart(2, '0')}`,
      productId: t.productId,
      variantId: null,
      assetVersion: 1,
      position: { x, y: mod.hung ? defaultWallMountHeight('mutfak-modulu', height, PERF_ROOM.ceilingHeight) : 0, z },
      rotationY: ROTATION[mod.wall],
      anchor: mod.hung ? 'WALL' : 'FLOOR',
      ...(mod.hung ? { wallIndex: mod.wall } : {}),
      origin: 'MANUAL',
      config: { templateRev: t.currentRev, width: m(mod.width), height, depth: m(mod.depth), options: mod.options ?? {}, ...finishes },
    };
  });
  if (lamp)
    items.push({
      id: 'perf-lamp',
      productId: lamp.productId,
      variantId: null,
      assetVersion: lamp.assetVersion,
      position: { x: PERF_ROOM.width / 2, y: m(PERF_ROOM.ceilingHeight * 1000 - lamp.height * 1000), z: PERF_ROOM.depth / 2 },
      rotationY: 0,
      anchor: 'CEILING',
      origin: 'MANUAL',
    });
  return SceneDocumentSchema.parse({ ...emptyScene(roomId), items });
}

/** The seeded perf lamp (an ACTIVE ceiling pendant with a current asset), or null when this database has none. */
export async function perfLamp(prisma: PrismaService): Promise<PerfLamp | null> {
  const product = await prisma.product.findFirst({
    where: { slug: PERF_LAMP_SLUG, status: 'ACTIVE', deletedAt: null, anchorType: 'CEILING' },
    select: { id: true, height: true, assets: { where: { isCurrent: true }, select: { version: true }, take: 1 } },
  });
  return product ? { productId: product.id, assetVersion: product.assets[0]?.version ?? 1, height: Number(product.height) } : null;
}

/** The seeded templates of the line, by seed key (current revision and finish kinds). */
export async function perfTemplates(prisma: PrismaService): Promise<Map<string, PerfTemplate>> {
  const rows = await prisma.productConfigTemplate.findMany({
    where: { line: { slug: PERF_LINE_SLUG }, seedKey: { not: null }, product: { deletedAt: null } },
    select: { productId: true, seedKey: true, currentRev: true, currentRevision: { select: { payload: true } } },
  });
  return new Map(
    rows.map((r) => [
      r.seedKey!,
      { productId: r.productId, currentRev: r.currentRev, finishKinds: ((r.currentRevision.payload as { finishKinds?: string[] }).finishKinds ?? []) as string[] },
    ]),
  );
}

/**
 * The real services the dev seed needs, wired by hand: the development seed runs under tsx (esbuild), which emits no
 * decorator metadata, so Nest's constructor injection cannot run there. The compiled CLI uses a Nest application
 * context instead. Configuration is the validated environment; CUSTOM_FURNITURE_ENABLED is forced on for this process
 * only, because the design check needs it (dev seed only, never the API). The room capture queue is never used by
 * `createRect`, so none is created (no Redis connection).
 */
export function devKitchenServices(env: NodeJS.ProcessEnv = process.env) {
  const values: Env = validateEnv({ ...env, CUSTOM_FURNITURE_ENABLED: 'true' });
  const config = new AppConfigService({ get: (key: keyof Env) => values[key] } as unknown as ConstructorParameters<typeof AppConfigService>[0]);
  const prisma = new PrismaService(config);
  const entitlements = new EntitlementsService(prisma);
  return {
    prisma,
    databaseUrl: values.DATABASE_URL,
    lines: new ConfigLinesService(prisma, new AuditService(prisma), config),
    entitlements,
    rooms: new RoomsService(prisma, entitlements, null as never, captureConsentVersionProvider.useValue),
    designs: new DesignsService(prisma, entitlements, config),
  };
}
export type DevKitchenServices = ReturnType<typeof devKitchenServices>;

/** Creates or reuses the perf user, room and design, and writes the scene once the server check passes. */
/** Hosts and port the perf step accepts, and the database name prefix (this window's local databases only). */
const PERF_HOSTS = ['localhost', '127.0.0.1'];
const PERF_PORT = '5432';
const PERF_DATABASE_PREFIX = 'keyif_cv3';

/**
 * Decides whether the dev seed creates the perf design: `skip` (with how to enable it) without `CV3_PERF_SEED=1`;
 * otherwise the password, or an error when PERF_PASSWORD is missing or the target is not a local `keyif_cv3*` database.
 */
export function perfSeedGate(env: NodeJS.ProcessEnv, databaseUrl: string): { run: true; password: string } | { run: false; message: string } {
  if (env.CV3_PERF_SEED !== '1')
    return {
      run: false,
      message: `perf design: skipped (set CV3_PERF_SEED=1 and PERF_PASSWORD=<password> to create "${PERF_DESIGN_NAME}"; local ${PERF_DATABASE_PREFIX}* databases on localhost:${PERF_PORT} only)`,
    };
  const password = env.PERF_PASSWORD ?? '';
  if (!password.trim()) throw new Error('perf design: CV3_PERF_SEED=1 needs PERF_PASSWORD (there is no default)');
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('perf design: DATABASE_URL does not parse');
  }
  const database = url.pathname.replace(/^\//, '');
  if (!PERF_HOSTS.includes(url.hostname) || (url.port || '5432') !== PERF_PORT || !database.startsWith(PERF_DATABASE_PREFIX))
    throw new Error(
      `perf design: refused on ${url.hostname}:${url.port || '5432'}/${database}; only ${PERF_DATABASE_PREFIX}* databases on localhost:${PERF_PORT} (nothing was written by this step)`,
    );
  return { run: true, password };
}

export async function seedPerfKitchen(
  { prisma, rooms, designs, entitlements }: DevKitchenServices,
  password: string,
  log: (line: string) => void = console.log,
): Promise<{ designId: string; userEmail: string }> {
  const existing = await prisma.user.findUnique({ where: { email: PERF_EMAIL }, select: { id: true, role: true } });
  if (existing && existing.role !== 'END_USER') throw new Error(`perf kitchen: ${PERF_EMAIL} exists and is not an END_USER`);
  const user =
    existing ??
    (await prisma.user.create({
      data: { email: PERF_EMAIL, passwordHash: await hashPassword(password), role: 'END_USER', name: 'CV3 Perf', emailVerified: true },
      select: { id: true, role: true },
    }));
  if ((await entitlements.forUser(user.id)).plan.code !== PERF_PLAN) await entitlements.switchUserPlan(user.id, PERF_PLAN);
  log(`perf user: ${PERF_EMAIL} ${existing ? 'reused' : 'created'} (${PERF_PLAN})`);

  const room =
    (await prisma.room.findFirst({ where: { userId: user.id, name: PERF_ROOM_NAME, deletedAt: null }, select: { id: true } })) ??
    (await rooms.createRect(user.id, PERF_ROOM));
  const design =
    (await prisma.design.findFirst({ where: { userId: user.id, roomId: room.id, name: PERF_DESIGN_NAME, deletedAt: null }, select: { id: true } })) ??
    (await designs.create(user.id, room.id, PERF_DESIGN_NAME));

  const lamp = await perfLamp(prisma);
  log(`perf lamp: ${lamp ? `${PERF_LAMP_SLUG} over the room centre` : `none (${PERF_LAMP_SLUG} is not seeded here)`}`);
  const scene = buildPerfKitchenScene(room.id, await perfTemplates(prisma), lamp);
  const stored = await prisma.design.findUniqueOrThrow({ where: { id: design.id }, select: { scene: true, version: true } });
  const { validation } = await designs.check(user.id, design.id, scene, CAPABILITIES);
  const blocks = validation.issues.filter((i) => i.severity === 'BLOCK');
  log(`perf design check: ok=${validation.ok}, ${validation.issues.length} issues (${blocks.length} BLOCK)${validation.issues.length ? `: ${validation.issues.map((i) => `${i.code}:${i.severity}`).join(', ')}` : ''}`);
  if (!validation.ok) throw new Error('perf kitchen: the design does not pass the server check');
  if (stableJson(stored.scene) === stableJson(scene)) log(`perf design: ${design.id} unchanged (version ${stored.version})`);
  else {
    // The check above is the save path's validation; the scene is written directly so the dev seed records no
    // placement events and never trips the placement quota of a stale plan.
    await prisma.design.update({
      where: { id: design.id },
      data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length, version: { increment: 1 } },
    });
    log(`perf design: ${design.id} written (${scene.items.length} items, room ${room.id})`);
  }
  return { designId: design.id, userEmail: PERF_EMAIL };
}
