/**
 * DEV ONLY — M0-05 spike data: two designs for measuring the web editor inside the mobile WebView.
 *
 *   (a) "Spike — typical": the living-room template with 12 seed products on the floor in a grid.
 *   (b) "Spike — budget":  the same room with 12 copies of a heavy product ("Spike heavy model") whose GLB is
 *       read from SPIKE_GLB (a local file path; the file is uploaded, never copied into the repo).
 *
 * Run against the local stack (API on :3000, worker running):
 *   SPIKE_GLB=/path/to/model.glb pnpm --filter @keyif/api exec tsx prisma/dev/spike-scenes.ts
 * Env: SPIKE_GLB (required for b), SPIKE_PASSWORD (default spike12345), SPIKE_API_URL (default
 * API_PUBLIC_URL + /api/v1). Idempotent: re-running reuses the user, room, product, asset and designs.
 *
 * The heavy GLB goes through the normal vendor upload endpoint so the worker validates it. If the worker
 * rejects it (e.g. CON-06 budget, or EXT_meshopt_compression it cannot decode), the script writes the object
 * straight to S3 and creates a VALIDATED Asset3D row itself — dev only, and it says so in the output.
 */
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import { config as loadEnv } from 'dotenv';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AnchorType,
  AssetSourceFormat,
  AssetStatus,
  AssetTier,
  PrismaClient,
  ProductStatus,
  SubscriptionStatus,
} from '../../src/generated/prisma/client';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

if (process.env.NODE_ENV === 'production') {
  console.error('spike-scenes is a development script and refuses to run with NODE_ENV=production.');
  process.exit(1);
}

const repoRoot = path.resolve(__dirname, '../../../..');
const API = (process.env.SPIKE_API_URL ?? `${process.env.API_PUBLIC_URL ?? 'http://localhost:3000'}/api/v1`).replace(/\/$/, '');
const SPIKE_EMAIL = 'spike@keyif.local';
const SPIKE_PASSWORD = process.env.SPIKE_PASSWORD ?? 'spike12345';
const TEMPLATE_KEY = 'living-room';
const ROOM_NAME = 'Spike room';
/** SPIKE_LABEL gives each heavy model its own product and design (e.g. sofa-2048, sofa-1024). */
const LABEL = process.env.SPIKE_LABEL?.trim() || null;
const HEAVY_SLUG = LABEL ? `spike-${LABEL}-model` : 'spike-heavy-model';
const HEAVY_NAME = LABEL ? `Spike ${LABEL} model` : 'Spike heavy model';
const BUDGET_DESIGN = LABEL ? `Spike — ${LABEL}` : 'Spike — budget';
const PREMIUM_PLAN = 'user_premium_monthly';
const ITEMS = 12;
const COLS = 4;
const ROWS = 3;
/** Keep the door (wall 0, inward swing ≤ 1 m) clear: the grid starts this far from wall 0. */
const DOOR_CLEARANCE = 1.2;
const MARGIN = 0.1;

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

// ───────────────────────────── HTTP ─────────────────────────────

class HttpError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`HTTP ${status}: ${JSON.stringify(body)}`);
  }
}

async function call<T>(method: string, route: string, options: { token?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${API}${route}`, {
    method,
    headers,
    body: options.form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
  });
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new HttpError(res.status, data);
  return data as T;
}

async function login(email: string, password: string): Promise<string> {
  return (await call<{ accessToken: string }>('POST', '/auth/login', { body: { email, password } })).accessToken;
}

// ───────────────────────────── GLB inspection (no decoder needed) ─────────────────────────────

type Vec3 = [number, number, number];
interface GltfJson {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { mesh?: number; children?: number[]; matrix?: number[]; translation?: Vec3; rotation?: [number, number, number, number]; scale?: Vec3 }[];
  meshes?: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[];
  accessors?: { count: number; min?: number[]; max?: number[]; normalized?: boolean; componentType: number }[];
}

function readGlbJson(buffer: Buffer): GltfJson {
  if (buffer.readUInt32LE(0) !== 0x46546c67) throw new Error('SPIKE_GLB is not a binary glTF (.glb) file');
  const length = buffer.readUInt32LE(12);
  return JSON.parse(buffer.subarray(20, 20 + length).toString('utf8')) as GltfJson;
}

/** Dequantises KHR_mesh_quantization normalised min/max. */
function dequantize(value: number, componentType: number, normalized?: boolean): number {
  if (!normalized) return value;
  switch (componentType) {
    case 5120: return Math.max(value / 127, -1);
    case 5121: return value / 255;
    case 5122: return Math.max(value / 32767, -1);
    case 5123: return value / 65535;
    default: return value;
  }
}

type Mat4 = number[];
const identity = (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}
function compose(t: Vec3 = [0, 0, 0], q: [number, number, number, number] = [0, 0, 0, 1], s: Vec3 = [1, 1, 1]): Mat4 {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function inspectGlb(json: GltfJson): { triangles: number; size: { width: number; depth: number; height: number } } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  const visit = (index: number, parent: Mat4) => {
    const node = json.nodes?.[index];
    if (!node) return;
    const world = multiply(parent, node.matrix ?? compose(node.translation, node.rotation, node.scale));
    if (node.mesh !== undefined) {
      for (const prim of json.meshes?.[node.mesh]?.primitives ?? []) {
        const pos = json.accessors?.[prim.attributes.POSITION!];
        if (!pos?.min || !pos.max) continue;
        const count = prim.indices !== undefined ? json.accessors![prim.indices]!.count : pos.count;
        if ((prim.mode ?? 4) === 4) triangles += Math.floor(count / 3);
        const lo = pos.min.map((v) => dequantize(v, pos.componentType, pos.normalized));
        const hi = pos.max.map((v) => dequantize(v, pos.componentType, pos.normalized));
        for (let corner = 0; corner < 8; corner++) {
          const p = [corner & 1 ? hi[0]! : lo[0]!, corner & 2 ? hi[1]! : lo[1]!, corner & 4 ? hi[2]! : lo[2]!];
          for (let axis = 0; axis < 3; axis++) {
            const v = world[axis]! * p[0]! + world[4 + axis]! * p[1]! + world[8 + axis]! * p[2]! + world[12 + axis]!;
            min[axis] = Math.min(min[axis]!, v);
            max[axis] = Math.max(max[axis]!, v);
          }
        }
      }
    }
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(root, identity());
  if (!Number.isFinite(min[0])) throw new Error('SPIKE_GLB has no measurable geometry');
  return { triangles, size: { width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] } };
}

// ───────────────────────────── steps ─────────────────────────────

async function ensureSpikeUser(): Promise<string> {
  let token: string;
  try {
    token = await login(SPIKE_EMAIL, SPIKE_PASSWORD);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 401) throw error;
    await call('POST', '/auth/register', {
      body: { name: 'Spike Tester', email: SPIKE_EMAIL, password: SPIKE_PASSWORD, privacyConsent: true },
    });
    token = await login(SPIKE_EMAIL, SPIKE_PASSWORD);
    console.log(`user: created ${SPIKE_EMAIL}`);
  }
  const user = await prisma.user.findUniqueOrThrow({ where: { email: SPIKE_EMAIL } });
  const active = await prisma.userSubscription.findFirst({
    where: { userId: user.id, status: SubscriptionStatus.ACTIVE },
    include: { plan: true },
  });
  if (active?.plan.code !== PREMIUM_PLAN) {
    await call('POST', '/users/me/plan', { token, body: { planCode: PREMIUM_PLAN } });
    console.log(`user: switched to ${PREMIUM_PLAN}`);
  }
  return token;
}

async function ensureRoom(token: string): Promise<{ id: string; polygon: [number, number][] }> {
  const rooms = await call<{ id: string; name: string }[]>('GET', '/rooms', { token });
  let id = rooms.find((r) => r.name === ROOM_NAME)?.id;
  if (!id) {
    id = (await call<{ id: string }>('POST', '/rooms/from-template', { token, body: { templateKey: TEMPLATE_KEY, name: ROOM_NAME } })).id;
    console.log(`room: created from template ${TEMPLATE_KEY}`);
  }
  const room = await prisma.room.findUniqueOrThrow({ where: { id } });
  return { id, polygon: room.floorPolygon as [number, number][] };
}

interface Cell { x: number; z: number; width: number; depth: number }

/** COLS × ROWS cells over the polygon's bounding box, starting DOOR_CLEARANCE away from wall 0 (z = min). */
function gridCells(polygon: [number, number][]): Cell[] {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  const x0 = Math.min(...xs) + MARGIN;
  const x1 = Math.max(...xs) - MARGIN;
  const z0 = Math.min(...zs) + DOOR_CLEARANCE;
  const z1 = Math.max(...zs) - MARGIN;
  const width = (x1 - x0) / COLS;
  const depth = (z1 - z0) / ROWS;
  const cells: Cell[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      cells.push({ x: x0 + width * (col + 0.5), z: z0 + depth * (row + 0.5), width, depth });
    }
  }
  return cells;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

function sceneItems(cells: Cell[], products: { id: string; assetVersion: number }[]) {
  return cells.slice(0, ITEMS).map((cell, i) => {
    const product = products[i % products.length]!;
    return {
      id: `spike-${String(i + 1).padStart(2, '0')}`,
      productId: product.id,
      variantId: null,
      assetVersion: product.assetVersion,
      position: { x: round(cell.x), y: 0, z: round(cell.z) },
      rotationY: 0,
      anchor: 'FLOOR' as const,
      origin: 'MANUAL' as const,
    };
  });
}

async function seedFloorProducts(cell: Cell): Promise<{ id: string; slug: string; assetVersion: number }[]> {
  const catalog = JSON.parse(await readFile(path.join(repoRoot, 'seed/catalog.json'), 'utf8')) as { products: { slug: string }[] };
  const rows = await prisma.product.findMany({
    where: {
      slug: { in: catalog.products.map((p) => p.slug) },
      status: ProductStatus.ACTIVE,
      anchorType: AnchorType.FLOOR,
      height: { gt: 0.05 }, // no rugs
      width: { lte: cell.width - 0.1 },
      depth: { lte: cell.depth - 0.1 },
    },
    include: { assets: { where: { isCurrent: true, status: AssetStatus.VALIDATED } } },
    orderBy: { slug: 'asc' },
  });
  const usable = rows.filter((p) => p.assets.length > 0);
  if (!usable.length) throw new Error('No seed floor products with a validated model fit the grid; run pnpm seed first.');
  return usable.map((p) => ({ id: p.id, slug: p.slug, assetVersion: p.assets[0]!.version }));
}

async function ensureHeavyProduct(glbPath: string, cell: Cell): Promise<{ id: string; assetVersion: number }> {
  const file = await readFile(glbPath);
  const sha = createHash('sha1').update(file).digest('hex').slice(0, 12);
  const { triangles, size } = inspectGlb(readGlbJson(file));
  // The editor scales each model uniformly to its declared size, so declare a size that fits a grid cell
  // (and under the ceiling) with the model's own proportions.
  const factor = Math.min(1, (cell.width - 0.15) / size.width, (cell.depth - 0.15) / size.depth, 2 / size.height);
  const dims = { width: round(size.width * factor), depth: round(size.depth * factor), height: round(size.height * factor) };
  console.log(`heavy GLB: ${(file.length / 1048576).toFixed(2)} MB, ${triangles.toLocaleString('en')} triangles, ` +
    `model ${round(size.width)} × ${round(size.depth)} × ${round(size.height)} m → declared ${dims.width} × ${dims.depth} × ${dims.height} m`);

  const catalog = JSON.parse(await readFile(path.join(repoRoot, 'seed/catalog.json'), 'utf8')) as {
    vendors: { email: string; slug: string }[];
    products: { vendorSlug: string; categorySlug: string }[];
  };
  const vendorSeed = catalog.vendors[0]!;
  const vendor = await prisma.vendorProfile.findUniqueOrThrow({ where: { slug: vendorSeed.slug } });
  const categorySlug = catalog.products.find((p) => p.vendorSlug === vendorSeed.slug)!.categorySlug;
  const category = await prisma.category.findUniqueOrThrow({ where: { slug: categorySlug } });
  const description = `Dev-only spike product (M0-05). Model sha1:${sha}`;
  const data = {
    vendorId: vendor.id,
    categoryId: category.id,
    name: HEAVY_NAME,
    description,
    price: 1,
    ...dims,
    anchorType: AnchorType.FLOOR,
    status: ProductStatus.ACTIVE,
    deletedAt: null,
  };
  const existing = await prisma.product.findUnique({ where: { slug: HEAVY_SLUG }, include: { assets: { where: { isCurrent: true } } } });
  const current = existing?.assets.find((a) => a.status === AssetStatus.VALIDATED);
  if (existing && current && existing.description === description) {
    console.log(`heavy product: reusing ${existing.id} (asset v${current.version}, same file)`);
    return { id: existing.id, assetVersion: current.version };
  }
  const product = await prisma.product.upsert({ where: { slug: HEAVY_SLUG }, create: { slug: HEAVY_SLUG, ...data }, update: data });
  console.log(`heavy product: ${existing ? 'updated' : 'created'} ${product.id} under vendor ${vendorSeed.slug}`);

  // 1) The normal path: vendor upload → worker validation (CON-06).
  // The seed vendors' password is SEED_VENDOR_PASSWORD (the same value `pnpm seed` used); none is written in the repo.
  const vendorPassword = process.env.SEED_VENDOR_PASSWORD?.trim();
  if (!vendorPassword) throw new Error('Set SEED_VENDOR_PASSWORD (the value `pnpm seed` used) to sign in as the seed vendor');
  const vendorToken = await login(vendorSeed.email, vendorPassword);
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(file)], { type: 'model/gltf-binary' }), path.basename(glbPath));
  const pending = await call<{ id: string }>('POST', `/vendor/products/${product.id}/assets/upload`, { token: vendorToken, form });
  let asset = { status: 'PENDING', rejectionReason: null as string | null, version: 0 };
  for (let i = 0; i < 90 && !['VALIDATED', 'REJECTED', 'FAILED'].includes(asset.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    asset = await call('GET', `/vendor/products/${product.id}/assets/${pending.id}`, { token: vendorToken });
  }
  if (asset.status === 'VALIDATED') {
    console.log(`heavy asset: VALIDATED by the worker (v${asset.version})`);
    return { id: product.id, assetVersion: asset.version };
  }

  // 2) Dev-only fallback: write the GLB straight to S3 and mark it VALIDATED.
  console.log(`heavy asset: worker result ${asset.status}${asset.rejectionReason ? ` — ${asset.rejectionReason}` : ' (timed out)'}`);
  console.log('heavy asset: DEV FALLBACK — writing the GLB directly to S3 and creating a VALIDATED Asset3D row (bypasses CON-06).');
  const s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT!,
    region: process.env.S3_REGION ?? 'us-east-1',
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() !== 'false',
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
  });
  const key = `products/${product.id}/assets/spike-${sha}.glb`;
  await s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET!, Key: key, Body: file, ContentType: 'model/gltf-binary', CacheControl: 'public, max-age=31536000, immutable' }));
  s3.destroy();
  const version = (await prisma.asset3D.count({ where: { productId: product.id } })) + 1;
  const created = await prisma.$transaction(async (tx) => {
    await tx.asset3D.updateMany({ where: { productId: product.id, isCurrent: true }, data: { isCurrent: false } });
    return tx.asset3D.create({
      data: {
        productId: product.id,
        tier: AssetTier.TIER3_VENDOR_SCAN,
        sourceFormat: AssetSourceFormat.GLB,
        rawObjectKey: key,
        glbObjectKey: key,
        glbUrl: `${process.env.ASSET_PUBLIC_URL!.replace(/\/$/, '')}/${key}`,
        triangleCount: triangles,
        fileSize: file.length,
        boundsWidth: dims.width,
        boundsDepth: dims.depth,
        boundsHeight: dims.height,
        version,
        status: AssetStatus.VALIDATED,
        isCurrent: true,
      },
    });
  });
  console.log(`heavy asset: v${created.version} → ${created.glbUrl}`);
  return { id: product.id, assetVersion: created.version };
}

async function ensureDesign(token: string, roomId: string, name: string, items: ReturnType<typeof sceneItems>): Promise<string> {
  const designs = await call<{ id: string; name: string; version: number }[]>('GET', `/designs?roomId=${roomId}`, { token });
  let design = designs.find((d) => d.name === name);
  if (!design) design = await call<{ id: string; name: string; version: number }>('POST', '/designs', { token, body: { roomId, name } });
  const scene = { schemaVersion: 1, roomId, items };
  try {
    await call('PUT', `/designs/${design.id}`, { token, body: { scene, baseVersion: design.version } });
  } catch (error) {
    if (error instanceof HttpError) console.error(`design "${name}" save failed:`, JSON.stringify(error.body, null, 2));
    throw error;
  }
  return design.id;
}

async function main(): Promise<void> {
  const glbPath = process.env.SPIKE_GLB;
  if (!glbPath) throw new Error('Set SPIKE_GLB to the path of the heavy .glb file.');
  const token = await ensureSpikeUser();
  const room = await ensureRoom(token);
  const cells = gridCells(room.polygon);
  const seedProducts = await seedFloorProducts(cells[0]!);
  const heavy = await ensureHeavyProduct(path.resolve(glbPath), cells[0]!);

  const typical = await ensureDesign(token, room.id, 'Spike — typical', sceneItems(cells, seedProducts));
  const budget = await ensureDesign(token, room.id, BUDGET_DESIGN, sceneItems(cells, [heavy]));

  console.log(`\nseed products used (${seedProducts.length} distinct, cycled to ${ITEMS}): ${seedProducts.map((p) => p.slug).join(', ')}`);
  console.log(`sign in as ${SPIKE_EMAIL} / ${SPIKE_PASSWORD === 'spike12345' ? 'spike12345' : '$SPIKE_PASSWORD'}`);
  console.log(`Spike — typical: ${typical}`);
  console.log(`${BUDGET_DESIGN}: ${budget}`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
