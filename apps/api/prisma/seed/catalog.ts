import { seedSurfaces } from './surfaces';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getBounds, NodeIO } from '@gltf-transform/core';
import { RoomDocumentSchema, type RoomDocument } from '@keyif/scene-schema';
import { hashPassword } from '../../src/auth/password';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  AssetSourceFormat,
  AssetStatus,
  AssetTier,
  CapabilityClass,
  Prisma,
  type PrismaClient,
  Role,
  RoomSource,
  AnchorType,
  FixtureType,
  type ProductStatus,
  type VariantType,
  type VendorStatus,
} from '../../src/generated/prisma/client';

interface CategorySeed {
  name: string;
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
    console.log(`storage: bucket policies unsupported, ${bucket} must be made public by the provider`);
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

function validateCatalog(catalog: CatalogSeed): void {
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

  for (const category of catalog.categories) {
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

/** English names of the seeded categories (the same list as migration 20261006190000_category_name_en). */
const CATEGORY_NAME_EN: Record<string, string> = {
  'zemin-ve-duvar': 'Floor & Wall', parke: 'Parquet', laminat: 'Laminate', fayans: 'Tiles',
  seramik: 'Ceramic', boya: 'Paint', 'hali-kaplama': 'Carpet Flooring', tas: 'Stone',
  'duvar-paneli': 'Wall Panels',
  mobilya: 'Furniture', aydinlatma: 'Lighting', dekorasyon: 'Decoration', 'yapi-elemanlari': 'Building Elements',
  'avize-sarkit': 'Chandeliers & Pendants', hali: 'Rugs', kapi: 'Doors', ayna: 'Mirrors', lambader: 'Floor Lamps',
  'oturma-grubu': 'Seating', pencere: 'Windows', 'duvar-kagidi': 'Wallpaper', 'masa-lambasi': 'Table Lamps', tablo: 'Wall Art',
  'yatak-odasi': 'Bedroom', 'duvar-aplik': 'Wall Lights', 'masa-sandalye': 'Tables & Chairs', perde: 'Curtains',
  depolama: 'Storage', spot: 'Spotlights', 'led-serit': 'LED Strips', set: 'Sets', kanepe: 'Sofas', kitaplik: 'Bookcases',
  yatak: 'Beds', 'yemek-masasi': 'Dining Tables', koltuk: 'Armchairs', komodin: 'Nightstands', sandalye: 'Chairs',
  berjer: 'Lounge Chairs', gardirop: 'Wardrobes', sehpa: 'Coffee Tables',
};

async function seedCategories(prisma: PrismaClient, categories: CategorySeed[]): Promise<void> {
  const depths = new Map<string, number>();
  for (const category of categories) {
    const depth = category.parentSlug === null ? 0 : (depths.get(category.parentSlug) ?? -1) + 1;
    if (depth < 0 || depth > 2)
      throw new Error(`Invalid category order or depth: ${category.slug}`);
    const parent = category.parentSlug
      ? await prisma.category.findUniqueOrThrow({ where: { slug: category.parentSlug } })
      : null;
    const saved = await prisma.category.upsert({
      where: { slug: category.slug },
      create: {
        name: category.name,
        nameEn: CATEGORY_NAME_EN[category.slug] ?? null,
        slug: category.slug,
        parentId: parent?.id ?? null,
        depth,
        sortOrder: category.sortOrder,
      },
      update: {
        name: category.name,
        nameEn: CATEGORY_NAME_EN[category.slug] ?? null,
        parentId: parent?.id ?? null,
        depth,
        sortOrder: category.sortOrder,
      },
    });
    const anchors: Partial<Record<string, AnchorType[]>> = {
      parke: [AnchorType.FLOOR], laminat: [AnchorType.FLOOR],
      'hali-kaplama': [AnchorType.FLOOR],
      fayans: [AnchorType.FLOOR, AnchorType.WALL],
      seramik: [AnchorType.FLOOR, AnchorType.WALL],
      tas: [AnchorType.FLOOR, AnchorType.WALL],
      'duvar-kagidi': [AnchorType.WALL], boya: [AnchorType.WALL, AnchorType.CEILING],
      kapi: [AnchorType.WALL], pencere: [AnchorType.WALL], 'duvar-paneli': [AnchorType.WALL],
    };
    const allowedAnchors = anchors[category.slug];
    if (allowedAnchors) {
      const rule = { defaultAnchor: allowedAnchors[0]!, defaultFixture: FixtureType.NONE, allowedAnchors };
      await prisma.categoryPlacementRule.upsert({
        where: { categoryId: saved.id }, create: { categoryId: saved.id, ...rule }, update: rule,
      });
    }
    depths.set(category.slug, depth);
  }
  console.log(`categories: ${categories.length} upserted`);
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
    await seedCategories(prisma, catalog.categories);
    await seedVendors(prisma, catalog.vendors);
    await seedProducts(prisma, catalog, storage);
    await seedSurfaces(prisma, catalog.products, async (file, key) => {
      await uploadIfChanged(storage.client, storage.bucket, key, file, 'image/jpeg');
      return `${storage.publicUrl}/${key}`;
    });
    await seedBundleMembers(prisma, catalog);
    await seedRooms(prisma);
  } finally {
    storage.client.destroy();
  }
}
