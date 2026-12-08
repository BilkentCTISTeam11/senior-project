/**
 * S4-01 §3 (docs/tasks/S4-01-demo-vendor.md): Renoda's panel demo store `renoda-ornek-magaza` with 15–18 products (one
 * image each, rendered from its model by `render-panel-demo-images.ts`), 3 invented customers, their rooms/designs and
 * 3 sample inquiry threads. Development/test only, idempotent.
 *
 *   pnpm --filter @keyif/api seed:panel-demo -- --expect-database <db> --expect-bucket <bucket> [--dry-run]
 *
 * Guards before any write: NODE_ENV=production is refused; DATABASE_URL must be a local host (localhost, 127.0.0.1, ::1),
 * not port 5433/5434, with a session database name (`keyif_s<N>`, `_e2e`, `_smoke`); S3_ENDPOINT must be localhost or
 * 127.0.0.1; `current_database()` must equal --expect-database; S3_BUCKET must equal --expect-bucket; the owner e-mail
 * (trimmed, lower case) is create-only and never takes over an existing account or another owner's store; the owner
 * password (create or --reset-owner-password) is resolved and checked. --dry-run reads and prints the plan, writes
 * nothing and uploads nothing.
 * Direct Prisma writes only (no messaging service): no mail and no notification is sent.
 * A rerun restores the products (active, not deleted, not taken down; asset v1 current; opening/curtain spec as listed) and
 * soft-deletes the store's retired products (`PANEL_DEMO_RETIRED_SLUGS`, a fixed list; a product the demo user made in the
 * panel is never touched); a product slug held by another vendor is refused, never moved; it restores the sample threads' messages,
 * but does not remove MessageReport rows filed in the sample threads (a report on a removed message keeps its row, with
 * `messageId` set null by the foreign key).
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { config as loadEnv } from 'dotenv';
import { SCHEMA_VERSION } from '@keyif/scene-schema';
import { NOT_CLOSED_REMOTELY } from '../../src/auth/events/auth-events.service';
import { hashPassword } from '../../src/auth/password';
import { isPanelDemoCustomerEmail } from '../../src/common/demo-vendors';
import { displayOnlyIds, isDisplayOnlyVendorSlug } from '../../src/catalog/display-only';
import { placeable } from '../../src/config-lines/template-visibility';
import {
  AssetSourceFormat,
  AssetStatus,
  AssetTier,
  InquiryStatus,
  Prisma,
  PrismaClient,
  ProductStatus,
  Role,
  RoomSource,
  VendorMemberRole,
  VendorStatus,
} from '../../src/generated/prisma/client';
import { DEFAULT_LEVEL_NAME } from '../../src/homes/homes.rules';
import { buildDesignSnapshot } from '../../src/messaging/design-snapshot';
import { CATALOGUE_PRODUCT_INCLUDE, pricedProductOf } from '../../src/rooms/priced-product';
import { ensureBucket } from '../../src/storage/ensure-bucket';
import { createStorage, inspectModel, uploadIfChanged } from '../seed/storage';
import {
  IMAGE_SIZE,
  PANEL_DEMO_COMPANY_NAME,
  PANEL_DEMO_CUSTOMERS,
  PANEL_DEMO_DEFAULT_OWNER_EMAIL,
  PANEL_DEMO_DESCRIPTION,
  PANEL_DEMO_LOCATION,
  PANEL_DEMO_OWNER_NAME,
  PANEL_DEMO_PLAN_CODE,
  PANEL_DEMO_PRODUCTS,
  PANEL_DEMO_RETIRED_SLUGS,
  PANEL_DEMO_SLUG,
  PANEL_DEMO_TAX_ID,
  panelDemoRoomDocument,
  panelDemoScene,
  type PanelDemoCustomer,
} from './panel-demo-data';
import {
  assertExpectedBucket,
  assertExpectedDatabase,
  assertLocalSessionDatabase,
  assertLocalStorageEndpoint,
  assertNotProduction,
  assertOwnerTakeover,
  canonicalJson,
  describeDatabaseUrl,
  digestRow,
  normalizeOwnerEmail,
  ownerPasswordForCreate,
  ownerPasswordForReset,
  PanelDemoRefusal,
  parsePanelDemoArgs,
} from './panel-demo-guards';
import { randomSeedPassword, type SeedPassword } from './seed-credentials';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

const repoRoot = path.resolve(__dirname, '../../../..');
const log = (line: string) => console.log(line);

/** The owner's password for this run, resolved (and refused) in main() before any write. */
type OwnerPassword = { kind: 'create'; password: SeedPassword } | { kind: 'reset'; value: string } | { kind: 'unchanged' };

interface Plan {
  ownerEmail: string;
  planId: string;
  categories: Map<string, string>;
  ownerExists: boolean;
  vendorId: string | null;
  existingProducts: Map<string, string>;
  /** The store's earlier `ornek-` products that the list no longer has and are not deleted yet (soft-deleted on apply). */
  staleProducts: { id: string; slug: string }[];
  existingCustomers: Set<string>;
}

/** Read-only: everything the run needs, and every refusal, before the first write. */
async function readPlan(prisma: PrismaClient, ownerEmail: string): Promise<Plan> {
  if (isPanelDemoCustomerEmail(ownerEmail))
    throw new PanelDemoRefusal('PANEL_DEMO_VENDOR_EMAIL must not be a sample-customer address.');
  const plan = await prisma.planDefinition.findUnique({ where: { code: PANEL_DEMO_PLAN_CODE }, select: { id: true } });
  if (!plan) throw new PanelDemoRefusal(`Plan ${PANEL_DEMO_PLAN_CODE} is missing (run the base seed first).`);
  // S5: the demo store sells nothing display-only; a store slug on the display-only list would make every product display-only.
  if (isDisplayOnlyVendorSlug(PANEL_DEMO_SLUG))
    throw new PanelDemoRefusal(`Store slug ${PANEL_DEMO_SLUG} is on the display-only vendor list (S5); refusing.`);

  const slugs = [...new Set(PANEL_DEMO_PRODUCTS.map((p) => p.categorySlug))];
  const categoryRows = await prisma.category.findMany({
    where: { slug: { in: slugs } },
    select: { id: true, slug: true, placementRule: { select: { categoryId: true } } },
  });
  const categories = new Map(categoryRows.map((c) => [c.slug, c.id]));
  const missing = slugs.filter((s) => !categories.has(s));
  if (missing.length) throw new PanelDemoRefusal(`Missing categories (never created here): ${missing.join(', ')}`);
  const noRule = categoryRows.filter((c) => !c.placementRule).map((c) => c.slug);
  if (noRule.length) throw new PanelDemoRefusal(`Categories without a placement rule: ${noRule.join(', ')}`);

  const vendor = await prisma.vendorProfile.findUnique({ where: { slug: PANEL_DEMO_SLUG }, select: { id: true, userId: true } });
  const owner = await prisma.user.findUnique({
    where: { email: ownerEmail },
    select: {
      id: true,
      role: true,
      deletedAt: true,
      vendorProfile: { select: { slug: true } },
      vendorMembership: { select: { vendorId: true } },
    },
  });
  assertOwnerTakeover(ownerEmail, vendor, owner);
  if (owner) {
    if (owner.role !== Role.VENDOR_USER) throw new PanelDemoRefusal(`${ownerEmail} exists with role ${owner.role}.`);
    if (owner.vendorProfile && owner.vendorProfile.slug !== PANEL_DEMO_SLUG)
      throw new PanelDemoRefusal(`${ownerEmail} already owns vendor ${owner.vendorProfile.slug}.`);
    if (owner.vendorMembership && owner.vendorMembership.vendorId !== vendor?.id)
      throw new PanelDemoRefusal(`${ownerEmail} is a member of another vendor.`);
  }

  const products = await prisma.product.findMany({
    where: { slug: { in: PANEL_DEMO_PRODUCTS.map((p) => p.slug) } },
    select: { id: true, slug: true, vendorId: true },
  });
  const foreign = products.filter((p) => p.vendorId !== vendor?.id).map((p) => p.slug);
  if (foreign.length) throw new PanelDemoRefusal(`Product slugs owned by another vendor: ${foreign.join(', ')}`);
  await assertPurchasableDemoProducts(prisma, products.map((p) => p.id));

  const customers = await prisma.user.findMany({
    where: { email: { in: PANEL_DEMO_CUSTOMERS.map((c) => c.email) } },
    select: { id: true, email: true, role: true },
  });
  const wrongRole = customers.filter((c) => c.role !== Role.END_USER).map((c) => c.email);
  if (wrongRole.length) throw new PanelDemoRefusal(`Sample customers with a non END_USER role: ${wrongRole.join(', ')}`);
  const customerIds = new Map(customers.map((c) => [c.email, c.id]));

  // Fixed-id rows must belong to the same sample customer (never overwrite someone else's row).
  for (const c of PANEL_DEMO_CUSTOMERS) {
    const userId = customerIds.get(c.email) ?? null;
    const rows = await Promise.all([
      prisma.home.findUnique({ where: { id: c.homeId }, select: { userId: true } }),
      prisma.room.findUnique({ where: { id: c.roomId }, select: { userId: true } }),
      prisma.design.findUnique({ where: { id: c.designId }, select: { userId: true } }),
      prisma.inquiryThread.findUnique({ where: { id: c.threadId }, select: { userId: true } }),
    ]);
    if (rows.some((r) => r && r.userId !== userId))
      throw new PanelDemoRefusal(`A fixed id of ${c.email} is taken by another account's row.`);
    // A level has no user: it must be on the sample customer's own home (whose owner is checked above).
    const level = await prisma.homeLevel.findUnique({ where: { id: c.levelId }, select: { homeId: true } });
    if (level && level.homeId !== c.homeId) throw new PanelDemoRefusal(`Home level ${c.levelId} belongs to another home.`);
    const space = await prisma.homeSpace.findUnique({ where: { id: c.spaceId }, select: { roomId: true } });
    if (space && space.roomId !== c.roomId) throw new PanelDemoRefusal(`Home space ${c.spaceId} belongs to another room.`);
    const roomSpace = await prisma.homeSpace.findUnique({ where: { roomId: c.roomId }, select: { id: true } });
    if (roomSpace && roomSpace.id !== c.spaceId) throw new PanelDemoRefusal(`Room ${c.roomId} already has another home space.`);
    const messages = await prisma.message.findMany({ where: { id: { in: c.messages.map((m) => m.id) } }, select: { threadId: true } });
    if (messages.some((m) => m.threadId !== c.threadId)) throw new PanelDemoRefusal(`A fixed message id of ${c.email} is in another thread.`);
  }

  return {
    ownerEmail,
    planId: plan.id,
    categories,
    ownerExists: !!owner,
    vendorId: vendor?.id ?? null,
    existingProducts: new Map(products.map((p) => [p.slug, p.id])),
    staleProducts: vendor ? await staleDemoProducts(prisma, vendor.id) : [],
    existingCustomers: new Set(customers.map((c) => c.email)),
  };
}

/**
 * The store's retired products (`PANEL_DEMO_RETIRED_SLUGS`, a fixed list) that are not soft-deleted yet. Only this vendor's
 * rows and only these slugs: another vendor's product, or one the demo user created in the panel, is never touched.
 */
async function staleDemoProducts(prisma: PrismaClient, vendorId: string): Promise<{ id: string; slug: string }[]> {
  return prisma.product.findMany({
    where: {
      vendorId,
      slug: { in: [...PANEL_DEMO_RETIRED_SLUGS] },
      OR: [{ status: { not: ProductStatus.DELETED } }, { deletedAt: null }],
    },
    select: { id: true, slug: true },
    orderBy: { slug: 'asc' },
  });
}

function printPlan(plan: Plan, publicUrl: string): void {
  const verb = (exists: boolean) => (exists ? 'update' : 'create');
  log(`plan: ${PANEL_DEMO_PLAN_CODE} (${plan.planId})`);
  log(`owner ${plan.ownerEmail}: ${verb(plan.ownerExists)}${plan.ownerExists ? ' (password unchanged)' : ' (new password)'}`);
  log(`vendor ${PANEL_DEMO_SLUG} "${PANEL_DEMO_COMPANY_NAME}": ${verb(!!plan.vendorId)}; member OWNER; location "${PANEL_DEMO_LOCATION.name}"`);
  for (const p of PANEL_DEMO_PRODUCTS) {
    const spec = p.opening ? `, opening ${p.opening.openingType}/${p.opening.operation}` : p.curtainType ? `, curtain ${p.curtainType}` : '';
    log(`product ${p.slug} [${p.categorySlug}, ${p.anchorType}/${p.fixtureType}${spec}] ${p.price} TRY: ${verb(plan.existingProducts.has(p.slug))}`);
    log(`  upload if changed: products/${p.slug}/${path.basename(p.sourceFile)} -> ${publicUrl}/products/${p.slug}/${path.basename(p.sourceFile)}`);
    log(`  upload if changed: products/${p.slug}/${path.basename(p.image)} (from ${p.image})`);
  }
  if (plan.staleProducts.length === 0) log('retired products: none to soft-delete');
  for (const p of plan.staleProducts) log(`retired product ${p.slug}: soft-delete (status DELETED, deletedAt now), as the vendor panel's delete`);
  for (const c of PANEL_DEMO_CUSTOMERS) {
    log(`customer ${c.email}: ${verb(plan.existingCustomers.has(c.email))}${plan.existingCustomers.has(c.email) ? '' : ' (random password, never printed)'}`);
    log(`  home/level/space/room ${c.roomId} "${c.roomName}", design ${c.designId} "${c.designName}" (${c.items.length} items)`);
    log(`  thread ${c.threadId} on ${c.threadProductSlug}: ${c.messages.length} messages; snapshot built at apply from the stored products`);
  }
}

async function upsertProducts(prisma: PrismaClient, plan: Plan, vendorId: string, storage: ReturnType<typeof createStorage>): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  let uploads = 0;
  for (const item of PANEL_DEMO_PRODUCTS) {
    const data = {
      vendorId,
      categoryId: plan.categories.get(item.categorySlug)!,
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
      externalUrl: null,
      status: ProductStatus.ACTIVE,
      isBundle: false,
      deletedAt: null,
      // A rerun restores a product an admin took down: the takedown columns the admin restore clears
      // (admin-products.controller.ts); the moderation columns are left as they are.
      takenDownAt: null,
      takedownReason: null,
      takenDownById: null,
      // S5: the store is hidden by its vendor flag (`isTest`), never by per-product test-listing flags.
      isTestListing: false,
    };
    // Never moves another vendor's product: the slug is re-checked here (readPlan refused it already) before the update.
    const found = await prisma.product.findUnique({ where: { slug: item.slug }, select: { id: true, vendorId: true } });
    if (found && found.vendorId !== vendorId) throw new PanelDemoRefusal(`Product slug ${item.slug} is owned by another vendor.`);
    const product = found
      ? await prisma.product.update({ where: { id: found.id }, data })
      : await prisma.product.create({ data: { slug: item.slug, ...data } });
    ids.set(item.slug, product.id);
    await prisma.productVariant.deleteMany({ where: { productId: product.id } });

    // Doors/windows and curtains get the spec rows `prisma/seed` writes for the seed's kapi/pencere/perde products
    // (`seed/surfaces.ts`, `DEMO_CURTAIN_TYPES`); a rerun restores them and removes a spec the product should not have.
    if (item.opening) {
      const opening = { ...item.opening, clearWidth: null, clearHeight: null, sillHeight: null, slideDepth: null, stackHint: null, slideMode: null };
      await prisma.productOpeningSpec.upsert({ where: { productId: product.id }, create: { productId: product.id, ...opening }, update: opening });
    } else await prisma.productOpeningSpec.deleteMany({ where: { productId: product.id } });
    if (item.curtainType) {
      const curtain = { curtainType: item.curtainType };
      await prisma.productCurtainSpec.upsert({ where: { productId: product.id }, create: { productId: product.id, ...curtain }, update: curtain });
    } else await prisma.productCurtainSpec.deleteMany({ where: { productId: product.id } });

    // One image, rendered from the product's own model (`render-panel-demo-images.ts`).
    const imageKey = `products/${item.slug}/${path.basename(item.image)}`;
    if (await uploadIfChanged(storage.client, storage.bucket, imageKey, path.join(repoRoot, item.image), 'image/jpeg')) uploads += 1;
    const images: Prisma.ProductImageCreateManyInput[] = [
      { productId: product.id, objectKey: imageKey, url: `${storage.publicUrl}/${imageKey}`, ...IMAGE_SIZE, sortOrder: 0 },
    ];
    // Replaced as in the seed, but only when different: every image row write bumps the product's content version.
    const current = await prisma.productImage.findMany({ where: { productId: product.id }, orderBy: { sortOrder: 'asc' } });
    const same =
      current.length === images.length &&
      current.every((row, i) => {
        const want = images[i]!;
        return row.objectKey === want.objectKey && row.url === want.url && row.width === want.width && row.height === want.height && row.sortOrder === want.sortOrder;
      });
    if (!same) {
      await prisma.productImage.deleteMany({ where: { productId: product.id } });
      if (images.length) await prisma.productImage.createMany({ data: images });
    }

    const modelPath = path.join(repoRoot, item.sourceFile);
    const objectKey = `products/${item.slug}/${path.basename(item.sourceFile)}`;
    if (await uploadIfChanged(storage.client, storage.bucket, objectKey, modelPath, 'model/gltf-binary')) uploads += 1;
    const metrics = await inspectModel(modelPath);
    const assetData = {
      tier: AssetTier.TIER3_VENDOR_SCAN,
      sourceFormat: AssetSourceFormat.GLB,
      rawObjectKey: objectKey,
      glbObjectKey: objectKey,
      glbUrl: `${storage.publicUrl}/${objectKey}`,
      ...metrics,
      version: 1,
      status: AssetStatus.VALIDATED,
      isCurrent: true,
      rejectionReason: null,
    };
    // A rerun restores v1 as the current asset: a later version (uploaded in the panel) stops being current.
    await prisma.asset3D.updateMany({ where: { productId: product.id, version: { not: 1 } }, data: { isCurrent: false } });
    const existing = await prisma.asset3D.findFirst({ where: { productId: product.id, version: 1 } });
    if (existing) await prisma.asset3D.update({ where: { id: existing.id }, data: assetData });
    else await prisma.asset3D.create({ data: { productId: product.id, ...assetData } });
  }
  log(`products: ${PANEL_DEMO_PRODUCTS.length} upserted, 3D assets: ${PANEL_DEMO_PRODUCTS.length} upserted, images: ${PANEL_DEMO_PRODUCTS.length}`);
  log(`S3 objects: ${uploads} uploaded; unchanged objects skipped`);

  // Retired products (fixed list): soft-deleted as the vendor panel deletes (vendor-products.controller.ts `remove`),
  // so designs and threads that point at them keep working. Re-read here: only rows still not deleted are written.
  const stale = await staleDemoProducts(prisma, vendorId);
  for (const p of stale)
    await prisma.product.update({ where: { id: p.id }, data: { status: ProductStatus.DELETED, deletedAt: new Date() } });
  log(`retired products soft-deleted: ${stale.length ? stale.map((p) => p.slug).join(', ') : 'none'}`);
  return ids;
}

async function upsertCustomer(prisma: PrismaClient, c: PanelDemoCustomer, vendorId: string, ownerId: string, productIds: Map<string, string>): Promise<void> {
  // Create-only password: random, hashed, never printed, never re-hashed on a rerun.
  const fields = { role: Role.END_USER, name: c.name, emailVerified: true };
  const user = (await prisma.user.findUnique({ where: { email: c.email }, select: { id: true } }))
    ? await prisma.user.update({ where: { email: c.email }, data: { ...fields, deletedAt: null } })
    : await prisma.user.create({ data: { email: c.email, passwordHash: await hashPassword(randomSeedPassword()), ...fields } });
  const document = panelDemoRoomDocument(c.room);
  await prisma.home.upsert({ where: { id: c.homeId }, create: { id: c.homeId, userId: user.id }, update: { userId: user.id, deletedAt: null } });
  const level = { homeId: c.homeId, name: DEFAULT_LEVEL_NAME, sortOrder: 0, elevation: 0 };
  await prisma.homeLevel.upsert({ where: { id: c.levelId }, create: { id: c.levelId, ...level }, update: level });
  const room = {
    userId: user.id,
    name: c.roomName,
    source: RoomSource.CONFIGURATOR_RECT,
    originClass: document.originClass,
    isTemplate: false,
    floorPolygon: document.floorPolygon,
    ceilingHeight: document.ceilingHeight,
    document: document as unknown as Prisma.InputJsonValue,
    schemaVersion: SCHEMA_VERSION,
    deletedAt: null,
  };
  await prisma.room.upsert({ where: { id: c.roomId }, create: { id: c.roomId, ...room }, update: room });
  const space = { homeId: c.homeId, levelId: c.levelId, roomId: c.roomId };
  await prisma.homeSpace.upsert({ where: { id: c.spaceId }, create: { id: c.spaceId, ...space }, update: space });

  const scene = panelDemoScene(c, productIds);
  const design = {
    userId: user.id,
    roomId: c.roomId,
    homeId: c.homeId,
    name: c.designName,
    scene: scene as unknown as Prisma.InputJsonValue,
    schemaVersion: SCHEMA_VERSION,
    version: 1,
    itemCount: scene.items.length,
    thumbnailUrl: null,
    homeDesignId: null,
    deletedAt: null,
  };
  await prisma.design.upsert({ where: { id: c.designId }, create: { id: c.designId, ...design }, update: design });

  // The snapshot through the real code: the catalogue row shape and mapping of `DesignsService.loadCatalogue`.
  const rows = await prisma.product.findMany({
    where: { id: { in: [...new Set(scene.items.map((i) => i.productId))] }, deletedAt: null },
    include: CATALOGUE_PRODUCT_INCLUDE,
  });
  const priced = new Map(rows.map((p) => [p.id, pricedProductOf(p, placeable(p))]));
  const first = c.messages.find((m) => m.attachDesign)!;
  const snapshot = buildDesignSnapshot({
    design: { name: c.designName, version: 1 },
    roomName: c.roomName,
    scene,
    room: document,
    priced,
    recipientVendorId: vendorId,
    capturedAt: new Date(first.sentAt),
  });
  const summary = JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonObject;

  const last = c.messages[c.messages.length - 1]!;
  const thread = {
    userId: user.id,
    vendorId,
    productId: productIds.get(c.threadProductSlug)!,
    status: InquiryStatus.OPEN,
    lastMessageAt: new Date(last.sentAt),
    createdAt: new Date(c.messages[0]!.sentAt),
    routedAt: null,
    vendorNote: null,
    restrictedAt: null,
  };
  await prisma.inquiryThread.upsert({ where: { id: c.threadId }, create: { id: c.threadId, ...thread }, update: thread });
  // A rerun restores the screenshot state: messages added in the panel to a sample thread are removed.
  await prisma.message.deleteMany({ where: { threadId: c.threadId, id: { notIn: c.messages.map((m) => m.id) } } });
  for (const m of c.messages) {
    const data = {
      threadId: c.threadId,
      senderId: m.from === 'customer' ? user.id : ownerId,
      body: m.body,
      attachedDesignId: m.attachDesign ? c.designId : null,
      attachedSummary: m.attachDesign ? summary : Prisma.DbNull,
      sentAt: new Date(m.sentAt),
      readAt: m.readAt ? new Date(m.readAt) : null,
    };
    await prisma.message.upsert({ where: { id: m.id }, create: { id: m.id, ...data }, update: data });
  }
  log(`customer ${c.email}: room, design (${scene.items.length} items, snapshot total ${snapshot.total} ${snapshot.currency}), thread with ${c.messages.length} messages`);
}

async function assertPurchasableDemoProducts(prisma: PrismaClient, productIds: readonly string[]): Promise<void> {
  const displayOnly = await displayOnlyIds(prisma, productIds);
  if (displayOnly.size) throw new PanelDemoRefusal(`${displayOnly.size} demo product(s) are display-only under S5; the demo must sell its products.`);
}

async function apply(
  prisma: PrismaClient,
  plan: Plan,
  storage: ReturnType<typeof createStorage>,
  ownerPassword: OwnerPassword,
): Promise<void> {
  await ensureBucket(storage.client, storage.bucket);
  // Hashed before the transaction (the hash is slow); resolved and checked in main() before any write.
  const newOwnerHash = ownerPassword.kind === 'create' ? await hashPassword(ownerPassword.password.value) : null;
  const resetHash = ownerPassword.kind === 'reset' ? await hashPassword(ownerPassword.value) : null;
  const ownerFields = { role: Role.VENDOR_USER, name: PANEL_DEMO_OWNER_NAME, emailVerified: true };
  const profile = {
    companyName: PANEL_DEMO_COMPANY_NAME,
    taxId: PANEL_DEMO_TAX_ID,
    description: PANEL_DEMO_DESCRIPTION,
    contactPhone: null,
    contactEmail: plan.ownerEmail,
    websiteUrl: null,
    status: VendorStatus.APPROVED,
    planId: plan.planId,
    // S5 (docs/tasks/catalog/S5-display-only-abo.md §6): a demo store is a test vendor, hidden from every public surface by
    // the data flag in every environment, on top of the production-only code list in common/demo-vendors.ts.
    isTest: true,
  };
  // One transaction: a new owner never exists without its store (the owner is create-only, so a half-done first run
  // would otherwise refuse every rerun).
  const { owner, vendor } = await prisma.$transaction(async (tx) => {
    // Create-only password: an existing owner keeps the password it has unless the operator asked for a reset.
    const owner = newOwnerHash
      ? await tx.user.create({ data: { email: plan.ownerEmail, passwordHash: newOwnerHash, ...ownerFields } })
      : await tx.user.update({ where: { email: plan.ownerEmail }, data: ownerFields });
    if (resetHash) {
      // Operator-requested reset (--reset-owner-password): as a password change (AuthService.changePassword), every
      // session of the owner ends; rows closed remotely stay, so their access tokens remain refused by JwtAuthGuard.
      await tx.user.update({ where: { id: owner.id }, data: { passwordHash: resetHash } });
      await tx.refreshToken.deleteMany({ where: { userId: owner.id, ...NOT_CLOSED_REMOTELY } });
    }
    // `userId` only on create: readPlan refused any other owner, and an update never reassigns it.
    const vendor = await tx.vendorProfile.upsert({
      where: { slug: PANEL_DEMO_SLUG },
      create: { slug: PANEL_DEMO_SLUG, userId: owner.id, ...profile },
      update: profile,
    });
    await tx.vendorMember.upsert({
      where: { userId: owner.id },
      create: { vendorId: vendor.id, userId: owner.id, role: VendorMemberRole.OWNER },
      update: { vendorId: vendor.id, role: VendorMemberRole.OWNER },
    });
    return { owner, vendor };
  });
  // Printed right after the commit, so a later failure (storage down) cannot lose the only copy.
  if (ownerPassword.kind === 'create' && ownerPassword.password.generated)
    log(`vendor password (random, this run only; set PANEL_DEMO_VENDOR_PASSWORD in .env to choose your own): ${ownerPassword.password.value}`);
  else if (ownerPassword.kind === 'create') log('vendor password: PANEL_DEMO_VENDOR_PASSWORD (not printed)');
  else if (ownerPassword.kind === 'reset') log('vendor password: reset to PANEL_DEMO_VENDOR_PASSWORD (not printed); refresh tokens revoked');
  else log('vendor password: unchanged (create-only)');
  const { name: locationName, ...location } = PANEL_DEMO_LOCATION;
  const existingLocation = await prisma.storeLocation.findFirst({ where: { vendorId: vendor.id, name: locationName } });
  if (existingLocation) await prisma.storeLocation.update({ where: { id: existingLocation.id }, data: location });
  else await prisma.storeLocation.create({ data: { vendorId: vendor.id, name: locationName, ...location } });
  log(`vendor ${PANEL_DEMO_SLUG}: upserted (owner ${plan.ownerEmail}, plan ${PANEL_DEMO_PLAN_CODE}, 1 store location)`);

  const productIds = await upsertProducts(prisma, plan, vendor.id, storage);
  // Recheck all seeded products with S5's catalogue rule before building the example design snapshots.
  await assertPurchasableDemoProducts(prisma, [...productIds.values()]);
  log(`display-only (S5): 0 of ${productIds.size} demo products`);
  for (const c of PANEL_DEMO_CUSTOMERS) await upsertCustomer(prisma, c, vendor.id, owner.id, productIds);
}

/**
 * Amendment 9 evidence: row counts and a sha256 over the demo rows' content columns (canonical JSON, sorted keys).
 * Excluded: the top-level `updatedAt` and `InquiryThread.number` columns (`digestRow`; JSON columns are hashed whole),
 * and the ids of delete+recreate rows (variants, images).
 */
export async function demoDigest(prisma: PrismaClient, ownerEmail: string): Promise<{ counts: Record<string, number>; sha256: string }> {
  const vendor = await prisma.vendorProfile.findUnique({ where: { slug: PANEL_DEMO_SLUG } });
  const vendorId = vendor?.id ?? '';
  const productIds = (await prisma.product.findMany({ where: { slug: { in: PANEL_DEMO_PRODUCTS.map((p) => p.slug) } }, select: { id: true } })).map((p) => p.id);
  const c = PANEL_DEMO_CUSTOMERS;
  const sets = {
    users: await prisma.user.findMany({ where: { email: { in: [ownerEmail, ...c.map((x) => x.email)] } }, orderBy: { email: 'asc' } }),
    vendorProfiles: vendor ? [vendor] : [],
    vendorMembers: await prisma.vendorMember.findMany({ where: { vendorId }, orderBy: { userId: 'asc' } }),
    storeLocations: await prisma.storeLocation.findMany({ where: { vendorId }, orderBy: { name: 'asc' } }),
    products: await prisma.product.findMany({ where: { id: { in: productIds } }, orderBy: { slug: 'asc' } }),
    assets: await prisma.asset3D.findMany({ where: { productId: { in: productIds } }, orderBy: [{ productId: 'asc' }, { version: 'asc' }] }),
    variants: (await prisma.productVariant.findMany({ where: { productId: { in: productIds } }, orderBy: [{ productId: 'asc' }, { sortOrder: 'asc' }] })).map(({ id: _id, ...v }) => v),
    images: (await prisma.productImage.findMany({ where: { productId: { in: productIds } }, orderBy: [{ productId: 'asc' }, { sortOrder: 'asc' }] })).map(({ id: _id, ...v }) => v),
    openingSpecs: await prisma.productOpeningSpec.findMany({ where: { productId: { in: productIds } }, orderBy: { productId: 'asc' } }),
    curtainSpecs: await prisma.productCurtainSpec.findMany({ where: { productId: { in: productIds } }, orderBy: { productId: 'asc' } }),
    // The store's retired products (fixed list): their soft-delete state.
    removedProducts: await prisma.product.findMany({
      where: { vendorId, slug: { in: [...PANEL_DEMO_RETIRED_SLUGS] } },
      select: { slug: true, status: true, deletedAt: true },
      orderBy: { slug: 'asc' },
    }),
    homes: await prisma.home.findMany({ where: { id: { in: c.map((x) => x.homeId) } }, orderBy: { id: 'asc' } }),
    homeLevels: await prisma.homeLevel.findMany({ where: { id: { in: c.map((x) => x.levelId) } }, orderBy: { id: 'asc' } }),
    homeSpaces: await prisma.homeSpace.findMany({ where: { id: { in: c.map((x) => x.spaceId) } }, orderBy: { id: 'asc' } }),
    rooms: await prisma.room.findMany({ where: { id: { in: c.map((x) => x.roomId) } }, orderBy: { id: 'asc' } }),
    designs: await prisma.design.findMany({ where: { id: { in: c.map((x) => x.designId) } }, orderBy: { id: 'asc' } }),
    threads: await prisma.inquiryThread.findMany({ where: { id: { in: c.map((x) => x.threadId) } }, orderBy: { id: 'asc' } }),
    messages: await prisma.message.findMany({ where: { threadId: { in: c.map((x) => x.threadId) } }, orderBy: { id: 'asc' } }),
  };
  const rows = Object.fromEntries(
    Object.entries(sets).map(([k, v]) => [k, (v as readonly Record<string, unknown>[]).map(digestRow)]),
  );
  const counts = Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length]));
  const sha256 = createHash('sha256').update(JSON.stringify(canonicalJson(rows))).digest('hex');
  return { counts, sha256 };
}

async function main(): Promise<void> {
  const args = parsePanelDemoArgs(process.argv.slice(2));
  assertNotProduction(process.env.NODE_ENV);
  const target = describeDatabaseUrl(process.env.DATABASE_URL);
  log(`database: ${target.database}`);
  log(`connection: ${target.masked}`);
  log(`bucket: ${process.env.S3_BUCKET ?? '(unset)'}  endpoint: ${process.env.S3_ENDPOINT ?? '(unset)'}`);
  log(`mode: ${args.dryRun ? 'DRY RUN (no writes, no uploads)' : 'APPLY'}${args.resetOwnerPassword ? ', reset owner password' : ''}`);
  // Allowlists before any connection: a local session database and a local object store only.
  assertLocalSessionDatabase(process.env.DATABASE_URL);
  assertLocalStorageEndpoint(process.env.S3_ENDPOINT);
  assertExpectedBucket(args.expectBucket, process.env.S3_BUCKET);
  const envPassword = process.env.PANEL_DEMO_VENDOR_PASSWORD;
  const resetPassword = args.resetOwnerPassword ? ownerPasswordForReset(envPassword) : null;

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    assertExpectedDatabase(args.expectDatabase, row?.db);
    const ownerEmail = normalizeOwnerEmail(process.env.PANEL_DEMO_VENDOR_EMAIL, PANEL_DEMO_DEFAULT_OWNER_EMAIL);
    const plan = await readPlan(prisma, ownerEmail);
    // Every password refusal precedes the first write (ensureBucket included), in a dry run too.
    const ownerPassword: OwnerPassword = !plan.ownerExists
      ? { kind: 'create', password: ownerPasswordForCreate(envPassword) }
      : resetPassword
        ? { kind: 'reset', value: resetPassword }
        : { kind: 'unchanged' };
    const storage = createStorage();
    try {
      printPlan(plan, storage.publicUrl);
      const before = await demoDigest(prisma, ownerEmail);
      log(`demo rows before: ${JSON.stringify(before.counts)} sha256=${before.sha256}`);
      if (args.dryRun) {
        log('dry run: nothing written, nothing uploaded');
        return;
      }
      await apply(prisma, plan, storage, ownerPassword);
      const after = await demoDigest(prisma, ownerEmail);
      log(`demo rows after:  ${JSON.stringify(after.counts)} sha256=${after.sha256}`);
      if (ownerPassword.kind === 'reset') log('owner password reset: the digest differs from "before" because the user rows include the password hash');
      log(before.sha256 === after.sha256 ? 'idempotent: demo rows unchanged by this run' : 'demo rows changed by this run');
    } finally {
      storage.client.destroy();
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module)
  main().catch((err) => {
    console.error(err instanceof PanelDemoRefusal ? `refused: ${err.message}` : err);
    process.exitCode = 1;
  });
