import {
  CreateBucketCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getBounds, NodeIO } from '@gltf-transform/core';
import { CategoryRolesSchema } from '@keyif/catalog-manifest';
import { RoomDocumentSchema, type RoomDocument } from '@keyif/scene-schema';
import { hashPassword } from '../../src/auth/password';
import { recessHostSlugs } from '../scripts/genCategoryRecess';
import { RETIRED_CATEGORY_SUCCESSORS } from './retired-categories';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AssetSourceFormat,
  AssetStatus,
  AssetTier,
  CapabilityClass,
  Prisma,
  type PrismaClient,
  Role,
  RoomType,
  RoomSource,
  type AnchorType,
  type FixtureType,
  type ProductStatus,
  type VariantType,
  type VendorStatus,
  VendorMemberRole,
} from '../../src/generated/prisma/client';

interface CategorySeed {
  name: string;
  nameEn: string;
  roomTypes: RoomType[];
  slug: string;
  parentSlug: string | null;
  sortOrder: number;
}

interface LocationSeed {
  name: string;
  address: string;
  city: string;
  district: string;
  latitude: number;
  longitude: number;
}

interface VendorSeed {
  email: string;
  password: string;
  name: string;
  companyName: string;
  slug: string;
  taxId: string;
  description: string;
  contactPhone: string;
  websiteUrl: string;
  status: VendorStatus;
  locations: LocationSeed[];
}

interface VariantSeed {
  name: string;
  type: VariantType;
  value: string;
  priceDelta: number;
  available: boolean;
}

interface ProductSeed {
  vendorSlug: string;
  categorySlug: string;
  name: string;
  slug: string;
  description: string;
  price: number;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
  fixtureType: FixtureType;
  materials: string[];
  colours: string[];
  styleTags: string[];
  externalUrl: string;
  status: ProductStatus;
  variants: VariantSeed[];
  asset: { file: string } | null;
  images: Array<{ file: string }>;
  /** task 19: this product is a set of other seed products, placed together with one click. */
  isBundle?: boolean;
  bundleMembers?: BundleMemberSeed[];
}

interface BundleMemberSeed {
  memberSlug: string;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  rotationDelta: number;
}

interface CatalogSeed {
  retiredCategorySlugs: string[];
  categories: CategorySeed[];
  vendors: VendorSeed[];
  products: ProductSeed[];
}

interface RoomIndexEntry {
  key: string;
  name: string;
  file: string;
}

interface ModelMetrics {
  triangleCount: number;
  fileSize: number;
  boundsWidth: number;
  boundsDepth: number;
  boundsHeight: number;
}

const repoRoot = path.resolve(__dirname, '../../../..');
const categoryRolesPath = path.join(repoRoot, 'packages/catalog-manifest/data/category-roles.json');
const seedRoot = path.join(repoRoot, 'seed');

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, 'utf8')) as T;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchBucket' ||
    candidate.name === 'NoSuchKey'
  );
}

function isNotImplemented(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return candidate.$metadata?.httpStatusCode === 501 || candidate.name === 'NotImplemented';
}

function createStorage(): {
  client: S3Client;
  bucket: string;
  publicUrl: string;
} {
  return {
    client: new S3Client({
      endpoint: requireEnv('S3_ENDPOINT'),
      region: process.env.S3_REGION ?? 'us-east-1',
      forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() !== 'false',
      credentials: {
        accessKeyId: requireEnv('S3_ACCESS_KEY_ID'),
        secretAccessKey: requireEnv('S3_SECRET_ACCESS_KEY'),
      },
    }),
    bucket: requireEnv('S3_BUCKET'),
    publicUrl: requireEnv('ASSET_PUBLIC_URL').replace(/\/$/, ''),
  };
}

async function ensureBucket(client: S3Client, bucket: string): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }

  // R2 has no bucket policies; public reads come from the bucket's custom domain instead
  // (docs/ops/deploy-ai-server.md).
  try {
    await putSeedReadPolicy(client, bucket);
  } catch (error) {
    if (!isNotImplemented(error)) throw error;
    console.log(
      `storage: bucket policies unsupported, ${bucket} must be made public by the provider`,
    );
  }
}

async function putSeedReadPolicy(client: S3Client, bucket: string): Promise<void> {
  await client.send(
    new PutBucketPolicyCommand({
      Bucket: bucket,
      Policy: JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Sid: 'SeedAssetsPublicRead',
            Effect: 'Allow',
            Principal: '*',
            Action: ['s3:GetObject'],
            Resource: [`arn:aws:s3:::${bucket}/products/*`],
          },
        ],
      }),
    }),
  );
}

async function uploadIfChanged(
  client: S3Client,
  bucket: string,
  key: string,
  filePath: string,
  contentType: string,
): Promise<boolean> {
  const file = await stat(filePath);
  try {
    const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (existing.ContentLength === file.size) return false;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: await readFile(filePath),
      ContentLength: file.size,
      ContentType: contentType,
    }),
  );
  return true;
}

function countPrimitiveTriangles(mode: number, vertexCount: number): number {
  if (mode === 4) return Math.floor(vertexCount / 3);
  if (mode === 5 || mode === 6) return Math.max(0, vertexCount - 2);
  return 0;
}

async function inspectModel(filePath: string): Promise<ModelMetrics> {
  const document = await new NodeIO().read(filePath);
  const scene = document.getRoot().getDefaultScene() ?? document.getRoot().listScenes()[0];
  if (!scene) throw new Error(`GLB has no scene: ${filePath}`);

  let triangleCount = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const vertexCount =
        primitive.getIndices()?.getCount() ?? primitive.getAttribute('POSITION')?.getCount();
      if (vertexCount) triangleCount += countPrimitiveTriangles(primitive.getMode(), vertexCount);
    }
  }

  const bounds = getBounds(scene);
  const file = await stat(filePath);
  return {
    triangleCount,
    fileSize: file.size,
    boundsWidth: bounds.max[0] - bounds.min[0],
    boundsDepth: bounds.max[2] - bounds.min[2],
    boundsHeight: bounds.max[1] - bounds.min[1],
  };
}

export function validateCatalog(catalog: CatalogSeed): void {
  const categorySlugs = new Set(catalog.categories.map(({ slug }) => slug));
  const parentSlugs = new Set(
    catalog.categories.flatMap(({ parentSlug }) => (parentSlug === null ? [] : [parentSlug])),
  );
  const vendorSlugs = new Set(catalog.vendors.map(({ slug }) => slug));
  const productSlugs = new Set(catalog.products.map(({ slug }) => slug));

  if (categorySlugs.size !== catalog.categories.length)
    throw new Error('Category slugs must be unique');
  if (vendorSlugs.size !== catalog.vendors.length) throw new Error('Vendor slugs must be unique');
  if (productSlugs.size !== catalog.products.length)
    throw new Error('Product slugs must be unique');
  if (catalog.vendors.length !== 3) throw new Error('Catalog must contain exactly three vendors');
  if (catalog.products.length < 24 || catalog.products.length > 50) {
    throw new Error('Catalog must contain 24–50 products');
  }

  if (!Array.isArray(catalog.retiredCategorySlugs)) {
    throw new Error('Retired category slugs must be an array');
  }
  if (new Set(catalog.retiredCategorySlugs).size !== catalog.retiredCategorySlugs.length) {
    throw new Error('Retired category slugs must be unique');
  }
  for (const slug of catalog.retiredCategorySlugs) {
    if (!Object.hasOwn(RETIRED_CATEGORY_SUCCESSORS, slug) || categorySlugs.has(slug)) {
      throw new Error(`Invalid retired category slug: ${slug}`);
    }
  }
  const bySlug = new Map(catalog.categories.map((category) => [category.slug, category]));
  for (const category of catalog.categories) {
    if (typeof category.nameEn !== 'string' || !category.nameEn.trim()) {
      throw new Error(`Category ${category.slug} requires nameEn`);
    }
    if (
      !Array.isArray(category.roomTypes) ||
      category.roomTypes.some((type) => !Object.values(RoomType).includes(type))
    ) {
      throw new Error(`Invalid roomTypes for category ${category.slug}`);
    }
    if (!parentSlugs.has(category.slug) && category.roomTypes.length === 0) {
      throw new Error(`Leaf category ${category.slug} requires roomTypes`);
    }
    const visited = new Set([category.slug]);
    let ancestor = category;
    let depth = 0;
    while (ancestor.parentSlug !== null) {
      if (visited.has(ancestor.parentSlug)) throw new Error(`Category cycle: ${category.slug}`);
      visited.add(ancestor.parentSlug);
      const parent = bySlug.get(ancestor.parentSlug);
      if (!parent) throw new Error(`Unknown parent category: ${ancestor.parentSlug}`);
      depth += 1;
      if (depth > 2) throw new Error(`Invalid category depth: ${category.slug}`);
      ancestor = parent;
    }
    if (category.parentSlug !== null && !categorySlugs.has(category.parentSlug)) {
      throw new Error(`Unknown parent category: ${category.parentSlug}`);
    }
  }
  for (const product of catalog.products) {
    if (!categorySlugs.has(product.categorySlug) || parentSlugs.has(product.categorySlug)) {
      throw new Error(`Product ${product.slug} must reference a leaf category`);
    }
    if (!vendorSlugs.has(product.vendorSlug)) {
      throw new Error(`Product ${product.slug} references unknown vendor ${product.vendorSlug}`);
    }
    if (product.images.length === 0)
      throw new Error(`Product ${product.slug} needs at least one image`);
    if (product.isBundle) {
      if (!product.bundleMembers?.length)
        throw new Error(`Bundle ${product.slug} needs at least one member`);
      const memberSlugs = new Set<string>();
      for (const member of product.bundleMembers) {
        if (member.memberSlug === product.slug)
          throw new Error(`Bundle ${product.slug} cannot include itself`);
        if (memberSlugs.has(member.memberSlug))
          throw new Error(`Bundle ${product.slug} lists ${member.memberSlug} more than once`);
        memberSlugs.add(member.memberSlug);
        const memberProduct = catalog.products.find((p) => p.slug === member.memberSlug);
        if (!memberProduct)
          throw new Error(`Bundle ${product.slug} references unknown product ${member.memberSlug}`);
        if (memberProduct.isBundle)
          throw new Error(
            `Bundle ${product.slug} cannot include another bundle (${member.memberSlug})`,
          );
      }
    }
  }
}

/** Derived from the canonical seed; kept exported for capture-category consumers. */
export const CATEGORY_NAME_EN: Record<string, string> = Object.fromEntries(
  (
    JSON.parse(readFileSync(path.join(seedRoot, 'catalog.json'), 'utf8')) as CatalogSeed
  ).categories.map(({ slug, nameEn }) => [slug, nameEn]),
);

/** Retain products (including soft-deleted ones), fields and placement rules. */
export async function retireCategories(
  prisma: Prisma.TransactionClient,
  retiredSlugs: string[],
): Promise<void> {
  for (const slug of retiredSlugs) {
    const retired = await prisma.category.findUnique({ where: { slug } });
    if (!retired) continue;
    await prisma.category.updateMany({
      where: { parentId: retired.id },
      data: { parentId: null },
    });
    const successorSlug = RETIRED_CATEGORY_SUCCESSORS[slug];
    const successor = successorSlug
      ? await prisma.category.findUniqueOrThrow({ where: { slug: successorSlug } })
      : null;
    await prisma.proxyMeshTemplate.updateMany({
      where: { categoryId: retired.id },
      data: { categoryId: successor?.id ?? null },
    });
    const [products, fields, placementRules] = await Promise.all([
      prisma.product.count({ where: { categoryId: retired.id } }),
      prisma.categoryField.count({ where: { categoryId: retired.id } }),
      prisma.categoryPlacementRule.count({ where: { categoryId: retired.id } }),
    ]);
    if (products === 0 && fields === 0 && placementRules === 0) {
      await prisma.category.delete({ where: { id: retired.id } });
    } else {
      await prisma.category.update({ where: { id: retired.id }, data: { status: 'HIDDEN' } });
    }
  }
  await prisma.$executeRaw`
    WITH RECURSIVE tree AS (
      SELECT id, 0 AS depth FROM categories WHERE parent_id IS NULL
      UNION ALL
      SELECT c.id, tree.depth + 1 FROM categories c JOIN tree ON c.parent_id = tree.id
    )
    UPDATE categories c SET depth = tree.depth FROM tree
    WHERE c.id = tree.id AND c.depth IS DISTINCT FROM tree.depth
  `;
}

export async function seedCategories(
  prisma: PrismaClient,
  categories: CategorySeed[],
  retiredSlugs: string[],
): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      const pending = [...categories];
      const depths = new Map<string, number>();
      const ids = new Map<string, string>();
      while (pending.length) {
        const index = pending.findIndex(
          ({ parentSlug }) => parentSlug === null || depths.has(parentSlug),
        );
        if (index < 0) throw new Error('Invalid category cycle or missing parent');
        const category = pending.splice(index, 1)[0]!;
        const depth = category.parentSlug === null ? 0 : depths.get(category.parentSlug)! + 1;
        if (depth > 2) throw new Error(`Invalid category depth: ${category.slug}`);
        const data = {
          name: category.name,
          nameEn: category.nameEn,
          roomTypes: category.roomTypes,
          parentId: category.parentSlug === null ? null : ids.get(category.parentSlug)!,
          depth,
          sortOrder: category.sortOrder,
        };
        const saved = await tx.category.upsert({
          where: { slug: category.slug },
          create: { slug: category.slug, ...data },
          update: data,
        });
        ids.set(category.slug, saved.id);
        depths.set(category.slug, depth);
      }
      await retireCategories(tx, retiredSlugs);
      await seedPlacementRules(tx, categories, ids);
    },
    { timeout: 60_000 },
  );
  console.log(`categories: ${categories.length} upserted`);
}

/**
 * CV2-07a: a placement rule for every non-material leaf from the catalog-manifest role table (C7).
 * Create-only like migration 20261024100000_catalog_placement_rules, which runs first, so on a
 * migrated database this is mostly a no-op; rules an admin wrote are never touched.
 * CV2-09a1: the frozen recess hosts get `acceptsRecessed`; every default depth stays null.
 * CV2-05a7d: live roles supply widened mounts for new rows; migration
 * 20261027200000_catalog_mount_widening updates existing rows without changing seed create-only semantics.
 */
export async function seedPlacementRules(
  prisma: Pick<Prisma.TransactionClient, 'categoryPlacementRule'>,
  categories: CategorySeed[],
  ids: ReadonlyMap<string, string>,
  roleTable: unknown = JSON.parse(readFileSync(categoryRolesPath, 'utf8')),
  recessHosts: ReadonlySet<string> = new Set(recessHostSlugs()),
): Promise<void> {
  const roles = CategoryRolesSchema.parse(roleTable);
  const parents = new Set(categories.map((c) => c.parentSlug));
  const anchor = (mount: string) => mount.toUpperCase() as AnchorType;
  const data = categories
    .filter((c) => !parents.has(c.slug) && ids.has(c.slug))
    .flatMap((c) => {
      const role = roles[c.slug];
      if (!role) throw new Error(`Missing category role: ${c.slug}`);
      if (role.role === 'material') return [];
      return [
        {
          categoryId: ids.get(c.slug)!,
          defaultAnchor: anchor(role.defaultMount),
          defaultFixture: 'NONE' as FixtureType,
          allowedAnchors: role.mounts.map(anchor),
          carriesItems: role.carriesItems ?? false,
          ...(recessHosts.has(c.slug) ? { acceptsRecessed: true } : {}),
        },
      ];
    });
  if (data.length) await prisma.categoryPlacementRule.createMany({ data, skipDuplicates: true });
}

async function seedVendors(prisma: PrismaClient, vendors: VendorSeed[]): Promise<void> {
  const plan = await prisma.planDefinition.findUniqueOrThrow({ where: { code: 'vendor_free' } });
  let locationCount = 0;

  for (const vendor of vendors) {
    const passwordHash = await hashPassword(vendor.password);
    const user = await prisma.user.upsert({
      where: { email: vendor.email },
      create: {
        email: vendor.email,
        passwordHash,
        role: Role.VENDOR_USER,
        name: vendor.name,
        emailVerified: true,
      },
      update: {
        passwordHash,
        role: Role.VENDOR_USER,
        name: vendor.name,
        emailVerified: true,
        deletedAt: null,
      },
    });
    const profile = await prisma.vendorProfile.upsert({
      where: { slug: vendor.slug },
      create: {
        userId: user.id,
        companyName: vendor.companyName,
        slug: vendor.slug,
        taxId: vendor.taxId,
        description: vendor.description,
        contactPhone: vendor.contactPhone,
        contactEmail: vendor.email,
        websiteUrl: vendor.websiteUrl,
        status: vendor.status,
        planId: plan.id,
      },
      update: {
        userId: user.id,
        companyName: vendor.companyName,
        taxId: vendor.taxId,
        description: vendor.description,
        contactPhone: vendor.contactPhone,
        contactEmail: vendor.email,
        websiteUrl: vendor.websiteUrl,
        status: vendor.status,
        planId: plan.id,
      },
    });

    // The vendor panel admits only team members (TenantGuard); the applicant is the team owner.
    await prisma.vendorMember.upsert({
      where: { userId: user.id },
      create: { vendorId: profile.id, userId: user.id, role: VendorMemberRole.OWNER },
      update: { vendorId: profile.id, role: VendorMemberRole.OWNER },
    });
    for (const location of vendor.locations) {
      const existing = await prisma.storeLocation.findFirst({
        where: { vendorId: profile.id, name: location.name },
      });
      const data = {
        name: location.name,
        address: location.address,
        city: location.city,
        district: location.district,
        latitude: location.latitude,
        longitude: location.longitude,
      };
      if (existing) {
        await prisma.storeLocation.update({ where: { id: existing.id }, data });
      } else {
        await prisma.storeLocation.create({ data: { vendorId: profile.id, ...data } });
      }
      locationCount += 1;
    }
  }

  console.log(`vendors: ${vendors.length} users and profiles upserted`);
  console.log(`store locations: ${locationCount} upserted`);
}

async function seedProducts(
  prisma: PrismaClient,
  catalog: CatalogSeed,
  storage: ReturnType<typeof createStorage>,
): Promise<void> {
  const modelMetrics = new Map<string, ModelMetrics>();
  let variantCount = 0;
  let imageCount = 0;
  let assetCount = 0;
  let uploadCount = 0;

  for (const item of catalog.products) {
    const [vendor, category] = await Promise.all([
      prisma.vendorProfile.findUniqueOrThrow({ where: { slug: item.vendorSlug } }),
      prisma.category.findUniqueOrThrow({ where: { slug: item.categorySlug } }),
    ]);
    const data = {
      vendorId: vendor.id,
      categoryId: category.id,
      name: item.name,
      description: item.description,
      price: item.price,
      currency: 'TRY',
      width: item.width,
      depth: item.depth,
      height: item.height,
      anchorType: item.anchorType,
      fixtureType: item.fixtureType,
      materials: item.materials,
      colours: item.colours,
      styleTags: item.styleTags,
      externalUrl: item.externalUrl,
      status: item.status,
      isBundle: item.isBundle ?? false,
      deletedAt: null,
    };
    const product = await prisma.product.upsert({
      where: { slug: item.slug },
      create: { slug: item.slug, ...data },
      update: data,
    });

    await prisma.productVariant.deleteMany({ where: { productId: product.id } });
    if (item.variants.length > 0) {
      await prisma.productVariant.createMany({
        data: item.variants.map((variant, sortOrder) => ({
          productId: product.id,
          name: variant.name,
          type: variant.type,
          value: variant.value,
          priceDelta: variant.priceDelta,
          available: variant.available,
          sortOrder,
        })),
      });
    }
    variantCount += item.variants.length;

    const images = [];
    for (const [sortOrder, image] of item.images.entries()) {
      const objectKey = `products/${item.slug}/${image.file}`;
      const imagePath = path.join(seedRoot, 'assets/images', image.file);
      if (
        await uploadIfChanged(storage.client, storage.bucket, objectKey, imagePath, 'image/jpeg')
      ) {
        uploadCount += 1;
      }
      images.push({
        productId: product.id,
        objectKey,
        url: `${storage.publicUrl}/${objectKey}`,
        width: 1200,
        height: 900,
        sortOrder,
      });
    }
    await prisma.productImage.deleteMany({ where: { productId: product.id } });
    await prisma.productImage.createMany({ data: images });
    imageCount += images.length;

    if (item.asset) {
      const objectKey = `products/${item.slug}/${item.asset.file}`;
      const modelPath = path.join(seedRoot, 'assets/models', item.asset.file);
      if (
        await uploadIfChanged(
          storage.client,
          storage.bucket,
          objectKey,
          modelPath,
          'model/gltf-binary',
        )
      ) {
        uploadCount += 1;
      }
      let metrics = modelMetrics.get(item.asset.file);
      if (!metrics) {
        metrics = await inspectModel(modelPath);
        modelMetrics.set(item.asset.file, metrics);
      }
      const assetData = {
        tier: AssetTier.TIER3_VENDOR_SCAN,
        sourceFormat: AssetSourceFormat.GLB,
        rawObjectKey: objectKey,
        glbObjectKey: objectKey,
        glbUrl: `${storage.publicUrl}/${objectKey}`,
        triangleCount: metrics.triangleCount,
        fileSize: metrics.fileSize,
        boundsWidth: metrics.boundsWidth,
        boundsDepth: metrics.boundsDepth,
        boundsHeight: metrics.boundsHeight,
        version: 1,
        status: AssetStatus.VALIDATED,
        isCurrent: true,
        rejectionReason: null,
      };
      const existing = await prisma.asset3D.findFirst({
        where: { productId: product.id, version: 1 },
      });
      if (existing) {
        await prisma.asset3D.update({ where: { id: existing.id }, data: assetData });
      } else {
        await prisma.asset3D.create({ data: { productId: product.id, ...assetData } });
      }
      assetCount += 1;
    }
  }

  console.log(`products: ${catalog.products.length} upserted`);
  console.log(`product variants: ${variantCount} replaced`);
  console.log(`product images: ${imageCount} replaced`);
  console.log(`3D assets: ${assetCount} upserted`);
  console.log(`S3 objects: ${uploadCount} uploaded; unchanged objects skipped`);
}

async function seedRooms(prisma: PrismaClient): Promise<void> {
  const index = await readJson<RoomIndexEntry[]>(path.join(seedRoot, 'rooms/index.json'));
  let openingCount = 0;

  for (const entry of index) {
    const input = await readJson<unknown>(path.join(seedRoot, 'rooms', entry.file));
    const document: RoomDocument = RoomDocumentSchema.parse(input);
    const jsonDocument = document as unknown as Prisma.InputJsonValue;
    const floorPolygon = document.floorPolygon as unknown as Prisma.InputJsonValue;
    const room = await prisma.room.upsert({
      where: { templateKey: entry.key },
      create: {
        userId: null,
        name: entry.name,
        source: RoomSource.TEMPLATE,
        originClass: CapabilityClass.C,
        isTemplate: true,
        templateKey: entry.key,
        floorPolygon,
        ceilingHeight: document.ceilingHeight,
        document: jsonDocument,
        schemaVersion: document.schemaVersion,
      },
      update: {
        userId: null,
        name: entry.name,
        source: RoomSource.TEMPLATE,
        originClass: CapabilityClass.C,
        isTemplate: true,
        floorPolygon,
        ceilingHeight: document.ceilingHeight,
        document: jsonDocument,
        schemaVersion: document.schemaVersion,
        deletedAt: null,
      },
    });

    await prisma.roomOpening.deleteMany({ where: { roomId: room.id } });
    if (document.openings.length > 0) {
      await prisma.roomOpening.createMany({
        data: document.openings.map((opening) => ({
          roomId: room.id,
          wallIndex: opening.wallIndex,
          type: opening.type,
          width: opening.width,
          height: opening.height,
          sillHeight: opening.sillHeight,
          offset: opening.offset,
          swing: opening.swing,
        })),
      });
    }
    openingCount += document.openings.length;
  }

  console.log(`room templates: ${index.length} upserted`);
  console.log(`room openings: ${openingCount} replaced`);
}

/** task 19: resolves each bundle's members by slug (order-independent — a bundle may list a
 *  member seeded earlier or later in `catalog.json`) and replaces its `BundleMember` rows. */
async function seedBundleMembers(prisma: PrismaClient, catalog: CatalogSeed): Promise<void> {
  let memberCount = 0;
  for (const item of catalog.products) {
    if (!item.isBundle) continue;
    const bundle = await prisma.product.findUniqueOrThrow({ where: { slug: item.slug } });
    await prisma.bundleMember.deleteMany({ where: { bundleProductId: bundle.id } });
    const members = item.bundleMembers ?? [];
    for (const [sortOrder, member] of members.entries()) {
      const memberProduct = await prisma.product.findUniqueOrThrow({
        where: { slug: member.memberSlug },
      });
      await prisma.bundleMember.create({
        data: {
          bundleProductId: bundle.id,
          memberProductId: memberProduct.id,
          offsetX: member.offsetX,
          offsetY: member.offsetY,
          offsetZ: member.offsetZ,
          rotationDelta: member.rotationDelta,
          sortOrder,
        },
      });
    }
    memberCount += members.length;
  }
  console.log(`bundle members: ${memberCount} replaced`);
}

export async function seedCatalog(prisma: PrismaClient): Promise<void> {
  const catalog = await readJson<CatalogSeed>(path.join(seedRoot, 'catalog.json'));
  validateCatalog(catalog);
  const storage = createStorage();
  await ensureBucket(storage.client, storage.bucket);

  try {
    await seedCategories(prisma, catalog.categories, catalog.retiredCategorySlugs);
    await seedVendors(prisma, catalog.vendors);
    await seedProducts(prisma, catalog, storage);
    await seedBundleMembers(prisma, catalog);
    await seedRooms(prisma);
  } finally {
    storage.client.destroy();
  }
}
