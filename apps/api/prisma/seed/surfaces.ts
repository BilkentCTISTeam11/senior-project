import { type PrismaClient, type SurfaceTarget } from '../../src/generated/prisma/client';
import path from 'node:path';

const demos: {
  key: string;
  name: string;
  category: string;
  texture: string;
  targets: SurfaceTarget[];
  paintHex?: string;
  price: number;
  vendor: string;
  legacySlug: string;
}[] = [
  {
    key: 'oak-parquet',
    name: 'Meşe parke',
    category: 'parke',
    texture: 'oak',
    targets: ['FLOOR'],
    price: 180,
    vendor: 'lal-ev',
    legacySlug: 'surface-demo-parke-1',
  },
  {
    key: 'walnut-parquet',
    name: 'Ceviz parke',
    category: 'parke',
    texture: 'walnut',
    targets: ['FLOOR'],
    price: 205,
    vendor: 'mera-form',
    legacySlug: 'surface-demo-parke-2',
  },
  {
    key: 'laminate',
    name: 'Doğal laminat',
    category: 'laminat',
    texture: 'laminate',
    targets: ['FLOOR'],
    price: 230,
    vendor: 'odak-nesne',
    legacySlug: 'surface-demo-laminat-3',
  },
  {
    key: 'tile',
    name: 'Gri fayans',
    category: 'fayans',
    texture: 'tile',
    targets: ['FLOOR', 'WALL'],
    price: 255,
    vendor: 'lal-ev',
    legacySlug: 'surface-demo-fayans-4',
  },
  {
    key: 'ceramic',
    name: 'Krem seramik',
    category: 'seramik',
    texture: 'ceramic',
    targets: ['FLOOR', 'WALL'],
    price: 280,
    vendor: 'mera-form',
    legacySlug: 'surface-demo-seramik-5',
  },
  {
    key: 'wallpaper',
    name: 'Adaçayı duvar kağıdı',
    category: 'duvar-kagidi',
    texture: 'wallpaper',
    targets: ['WALL'],
    price: 305,
    vendor: 'odak-nesne',
    legacySlug: 'surface-demo-duvar-kagidi-6',
  },
  {
    key: 'white-paint',
    name: 'Beyaz iç cephe boya',
    category: 'boya',
    texture: 'paint-white',
    targets: ['WALL', 'CEILING'],
    paintHex: '#ffffff',
    price: 330,
    vendor: 'lal-ev',
    legacySlug: 'surface-demo-boya-7',
  },
  {
    key: 'sage-paint',
    name: 'Adaçayı boya',
    category: 'boya',
    texture: 'paint-sage',
    targets: ['WALL', 'CEILING'],
    paintHex: '#a3b3a1',
    price: 355,
    vendor: 'mera-form',
    legacySlug: 'surface-demo-boya-8',
  },
  {
    key: 'carpet',
    name: 'Yün halı kaplama',
    category: 'hali-kaplama',
    texture: 'carpet',
    targets: ['FLOOR'],
    price: 380,
    vendor: 'odak-nesne',
    legacySlug: 'surface-demo-hali-kaplama-9',
  },
  {
    key: 'stone',
    name: 'Doğal taş',
    category: 'tas',
    texture: 'stone',
    targets: ['FLOOR', 'WALL'],
    price: 405,
    vendor: 'lal-ev',
    legacySlug: 'surface-demo-tas-10',
  },
];

export async function seedSurfaces(
  prisma: PrismaClient,
  seededProducts: { slug: string; categorySlug: string }[],
  upload: (file: string, key: string) => Promise<string>,
) {
  for (const demo of demos) {
    const category = await prisma.category.findUniqueOrThrow({ where: { slug: demo.category } });
    const vendor = await prisma.vendorProfile.findUniqueOrThrow({ where: { slug: demo.vendor } });
    const slug = `surface-demo-${demo.key}`;
    // Rename only the old demo slug from this seed, preserving existing design references.
    const legacy = await prisma.product.findUnique({ where: { slug: demo.legacySlug } });
    if (legacy && !(await prisma.product.findUnique({ where: { slug } })))
      await prisma.product.update({ where: { id: legacy.id }, data: { slug } });
    const data = {
      name: demo.name,
      categoryId: category.id,
      vendorId: vendor.id,
      kind: 'SURFACE' as const,
      status: 'ACTIVE' as const,
      deletedAt: null,
      price: demo.price,
      width: 1,
      depth: 1,
      height: 0.01,
    };
    const p = await prisma.product.upsert({
      where: { slug },
      create: { slug, ...data },
      update: data,
    });
    const file = path.resolve(__dirname, `../../../../seed/assets/surfaces/${demo.texture}.jpg`);
    const colorMapUrl = demo.paintHex
      ? null
      : await upload(file, `products/${p.id}/surface/color.jpg`);
    const spec = {
      targets: demo.targets,
      priceUnit: demo.paintHex ? ('LITRE' as const) : ('M2' as const),
      repeatWidth: 1,
      repeatHeight: 1,
      colorMapUrl,
      normalMapUrl: null,
      roughnessMapUrl: null,
      paintHex: demo.paintHex ?? null,
      paintCode: null,
      coverageM2PerLitre: demo.paintHex ? 10 : null,
      coats: 2,
    };
    await prisma.productSurfaceSpec.upsert({
      where: { productId: p.id },
      create: { productId: p.id, ...spec },
      update: spec,
    });
    const objectKey = `products/${p.id}/images/preview.jpg`;
    const image = {
      objectKey,
      url: await upload(file, objectKey),
      width: 1024,
      height: 1024,
      sortOrder: 0,
    };
    const existing = await prisma.productImage.findFirst({
      where: { productId: p.id },
      orderBy: { sortOrder: 'asc' },
    });
    if (existing) await prisma.productImage.update({ where: { id: existing.id }, data: image });
    else await prisma.productImage.create({ data: { productId: p.id, ...image } });
  }
  for (const seed of seededProducts.filter((p) => ['kapi', 'pencere'].includes(p.categorySlug))) {
    const p = await prisma.product.findUniqueOrThrow({ where: { slug: seed.slug } });
    const spec = {
      openingType: seed.categorySlug === 'kapi' ? ('DOOR' as const) : ('WINDOW' as const),
      operation: seed.categorySlug === 'kapi' ? ('SINGLE_LEAF' as const) : ('FIXED' as const),
    };
    await prisma.productOpeningSpec.upsert({
      where: { productId: p.id },
      create: { productId: p.id, ...spec },
      update: spec,
    });
  }
  console.log(`surface demos: ${demos.length}`);
}
