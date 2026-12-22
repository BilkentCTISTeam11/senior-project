/**
 * M9-1b live mirror: the snapshot reader. The snapshot (`list.jsonl`, `categories.json`, `detail.jsonl`, `list.done`) is a point-in-time
 * copy of the public catalogue API made outside the repo. This file only reads it (`node:fs`, streaming) and validates every DTO with
 * zod; it keeps the fields the mirror needs and drops the rest (`otherFromVendor`, derived placement flags, ...). No network, no database.
 */
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = z.string().regex(UUID);
const nullableString = z.string().nullable();
const finite = z.number().refine(Number.isFinite);
const positive = finite.refine((n) => n > 0);
const nullableFinite = finite.nullable();
const nullableInt = z.number().int().nullable();

const ImageDto = z.object({
  id,
  url: z.string().min(1),
  width: nullableInt,
  height: nullableInt,
});
const AssetDto = z.object({
  id,
  version: z.number().int().positive(),
  // OC-10a part 10: TIER3_PHOTO_MODEL, an asset made by a vendor accepting a version of a photo model.
  tier: z.enum(['TIER1_TEAM', 'TIER2_PARAMETRIC', 'TIER3_VENDOR_SCAN', 'TIER3_PHOTO_MODEL']),
  glbUrl: z.string().min(1),
  mobileGlbUrl: nullableString,
  usdzUrl: nullableString,
  thumbnailUrl: nullableString,
  triangleCount: nullableInt,
  boundsWidth: nullableFinite,
  boundsDepth: nullableFinite,
  boundsHeight: nullableFinite,
  heightMap: z.unknown().nullable(),
  recessDepth: nullableFinite,
  recessShape: nullableString,
  // CV2-24 4c: optional with a null default, so snapshots taken before the drape columns existed still parse; a fold needs a drape.
  drape: z
    .object({
      version: z.number().int().positive(),
      side: finite,
      foot: finite,
      down: finite,
      refW: finite,
      refL: finite,
    })
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  fold: z
    .object({
      glbUrl: z.string().min(1),
      mobileGlbUrl: z.string().min(1),
      boundsWidth: finite,
      boundsDepth: finite,
      boundsHeight: finite,
      triangleCount: z.number().int(),
      fileSize: z.number().int(),
    })
    .nullable()
    .optional()
    .transform((v) => v ?? null),
}).refine((a) => !a.fold || !!a.drape, { message: 'asset fold without drape' });
const VariantDto = z.object({
  id,
  name: z.string(),
  type: z.enum(['MATERIAL', 'COLOUR', 'FINISH']),
  value: z.string(),
  priceDelta: finite,
  available: z.boolean(),
  sortOrder: z.number().int(),
  sku: nullableString,
  stock: nullableInt,
  minStock: nullableInt,
  leadTimeDays: nullableInt,
});
const SurfaceDto = z.object({
  targets: z.array(z.enum(['FLOOR', 'WALL', 'CEILING'])).min(1),
  priceUnit: z.enum(['M2', 'LITRE']),
  repeatWidth: positive,
  repeatHeight: positive,
  colorMapUrl: nullableString,
  normalMapUrl: nullableString,
  roughnessMapUrl: nullableString,
  paintHex: nullableString,
  paintCode: nullableString,
  coverageM2PerLitre: nullableFinite,
  coats: z.number().int(),
  wastePct: nullableFinite,
  packM2: nullableFinite,
});
/** `product_opening_specs` (Prisma `OpeningProductType` and `OpeningOperation`); the DB range checks are repeated by the planner. */
const OpeningDto = z.object({
  productId: id,
  openingType: z.enum(['DOOR', 'WINDOW']),
  operation: z.enum(['SINGLE_LEAF', 'DOUBLE_LEAF', 'SLIDING', 'FIXED', 'TILT_TURN']),
  clearWidth: nullableFinite,
  clearHeight: nullableFinite,
  sillHeight: nullableFinite,
  slideDepth: nullableFinite,
  stackHint: z.enum(['LEFT', 'RIGHT']).nullable(),
});
const VendorDto = z.object({
  id,
  slug: z.string().regex(/^[a-z0-9-]{1,64}$/),
  companyName: z.string().min(1),
  description: nullableString,
  contactPrefs: z.record(z.string(), z.unknown()).nullable(),
});
const FamilyAxis = z.enum([
  'COLOUR',
  'SIZE',
  'COLOUR_SIZE',
  'OTHER',
  'MATERIAL',
  'COLOUR_MATERIAL',
  'MATERIAL_SIZE',
  'COLOUR_MATERIAL_SIZE',
]);
const FamilyDto = z.object({
  id,
  axis: FamilyAxis,
  members: z.array(
    z.object({
      productId: id,
      label: z.string().min(1),
      axis: FamilyAxis,
      colourHex: z
        .string()
        .regex(/^#[0-9a-f]{6}$/)
        .nullable(),
    }),
  ),
});
const DetailDto = z.object({
  kind: z.enum(['OBJECT', 'SURFACE']),
  categorySlug: z.string().min(1),
  surface: SurfaceDto.nullable(),
  opening: OpeningDto.nullable(),
  id,
  slug: z.string().regex(/^[a-z0-9-]{1,200}$/),
  name: z.string().min(1),
  description: z
    .string()
    .nullable()
    .transform((v) => v ?? ''),
  price: finite.refine((n) => n >= 0),
  currency: z.literal('TRY'),
  width: positive,
  depth: positive,
  height: positive,
  anchorType: z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']),
  fixtureType: z.enum([
    'NONE',
    'CHANDELIER',
    'PENDANT',
    'SPOT',
    'LED_STRIP',
    'FLOOR_LAMP',
    'TABLE_LAMP',
    'SCONCE',
    'PANEL',
    'LINEAR',
  ]),
  materials: z.array(z.string()),
  colours: z.array(z.string()),
  styleTags: z.array(z.string()),
  externalUrl: nullableString,
  averageScore: finite,
  reviewCount: z.number().int(),
  isBundle: z.boolean(),
  bundleMembers: z.array(z.unknown()).nullable().optional(),
  images: z.array(ImageDto),
  variants: z.array(VariantDto),
  asset: AssetDto.nullable(),
  vendor: VendorDto,
  family: FamilyDto.nullable(),
});
const CreditCommon = {
  licenceId: z.string().min(1),
  licenceUrl: z.string().min(1),
  author: z.string().min(1),
  sourceUrl: z.string().min(1),
  changes: z.string(),
};
const ModelCredit = z.object({
  source: z.enum(['abo', 'renoda-fixture', 'renoda-sam3d']),
  ...CreditCommon,
  attribution: z.string().min(1),
  generator: z.object({ name: z.string(), termsUrl: z.string() }).nullable(),
  photo: z
    .object({
      author: z.string(),
      licenceId: z.string(),
      sourceUrl: z.string(),
      changes: z.string(),
    })
    .nullable(),
  images: z.array(
    z.object({ role: z.string().min(1), ...CreditCommon, attribution: z.string().min(1) }),
  ),
});
const TextureCredit = z.object({
  source: z.enum(['renoda-paint', 'ambientcg', 'polyhaven']),
  slot: z.enum(['color', 'normal', 'roughness']),
  ...CreditCommon,
});
const CreditsDto = z.object({
  models: z.array(ModelCredit),
  textures: z.array(TextureCredit),
});
const LineDto = z.object({
  slug: z.string(),
  detail: DetailDto,
  credits: CreditsDto.nullable(),
});
export type Detail = z.infer<typeof DetailDto>;
export type ModelCreditDto = z.infer<typeof ModelCredit>;
export type TextureCreditDto = z.infer<typeof TextureCredit>;
export interface DetailRecord {
  slug: string;
  detail: Detail;
  credits: { models: ModelCreditDto[]; textures: TextureCreditDto[] };
}
export interface CategoryNode {
  id: string;
  name: string;
  nameEn: string | null;
  slug: string;
  depth: number;
  roomTypes: string[];
  children: CategoryNode[];
}
const CategoryDto: z.ZodType<CategoryNode> = z.lazy(() =>
  z.object({
    id,
    name: z.string().min(1),
    nameEn: nullableString,
    slug: z.string().regex(/^[a-z0-9-]{1,100}$/),
    depth: z.number().int().min(0).max(2),
    roomTypes: z.array(z.string()),
    children: z.array(CategoryDto),
  }),
);
export interface SnapshotData {
  /** sha256 of each file (hex), and of the three lines `<sha>  <name>\n` in the fixed order list, categories, detail. */
  fileSha256: { list: string; categories: string; detail: string };
  digest: string;
  categories: CategoryNode[];
  /** Every slug of `list.jsonl`; it must equal the slugs of the detail records. */
  listSlugs: string[];
  details: DetailRecord[];
}
export const snapshotDigest = (files: SnapshotData['fileSha256']) =>
  createHash('sha256')
    .update(
      `${files.list}  list.jsonl\n${files.categories}  categories.json\n${files.detail}  detail.jsonl\n`,
    )
    .digest('hex');

const hashFile = (path: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
async function* lines(path: string): AsyncGenerator<{ n: number; text: string }> {
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let n = 0;
  for await (const text of rl) {
    n += 1;
    if (text.trim()) yield { n, text };
  }
}
/** Error messages carry the line number and the zod issue path only, never row content. */
const describe = (error: z.ZodError) =>
  error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.')}:${i.code}`)
    .join(',');

/** Reads and validates the whole snapshot. Throws `snapshot_invalid:<file>:<line>:<issues>` on the first bad record. */
export async function readSnapshot(dir: string): Promise<SnapshotData> {
  if (!existsSync(join(dir, 'list.done'))) throw new Error('snapshot_incomplete:list.done');
  const paths = {
    list: join(dir, 'list.jsonl'),
    categories: join(dir, 'categories.json'),
    detail: join(dir, 'detail.jsonl'),
  };
  for (const p of Object.values(paths)) if (!existsSync(p)) throw new Error('snapshot_incomplete');
  const fileSha256 = {
    list: await hashFile(paths.list),
    categories: await hashFile(paths.categories),
    detail: await hashFile(paths.detail),
  };
  const tree = z
    .array(CategoryDto)
    .safeParse(JSON.parse(readFileSync(paths.categories, 'utf8')) as unknown);
  if (!tree.success) throw new Error(`snapshot_invalid:categories:${describe(tree.error)}`);
  const listSlugs: string[] = [];
  for await (const { n, text } of lines(paths.list)) {
    const row = z.object({ slug: z.string() }).safeParse(JSON.parse(text) as unknown);
    if (!row.success) throw new Error(`snapshot_invalid:list:${n}`);
    listSlugs.push(row.data.slug);
  }
  const details: DetailRecord[] = [];
  for await (const { n, text } of lines(paths.detail)) {
    const row = LineDto.safeParse(JSON.parse(text) as unknown);
    if (!row.success) throw new Error(`snapshot_invalid:detail:${n}:${describe(row.error)}`);
    const { slug, detail, credits } = row.data;
    details.push({ slug, detail, credits: credits ?? { models: [], textures: [] } });
  }
  return {
    fileSha256,
    digest: snapshotDigest(fileSha256),
    categories: tree.data,
    listSlugs,
    details,
  };
}
