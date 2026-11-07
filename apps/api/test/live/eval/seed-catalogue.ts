import { PrismaPg } from '@prisma/adapter-pg';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '../../../src/generated/prisma/client';
import {
  HARD_ROOM_KEYS, HARDSUITE_ROOM_KEYS, loadHardBriefs, loadHardSuiteBriefs, TEMPLATE_KEYS, type HardRoomKey, type HardSuiteRoomKey, type RoomKey, type TemplateKey,
} from './briefs';
import { fixtureContentHash, type CatalogueFixture } from './catalogue';
import { hashOf } from './hash';
import { assertCurrentDatabase, parseEvalDatabaseUrl } from './db-guard';

/**
 * Seeds the freshly created eval database from the committed fixture. It owns the whole database (the database is dropped and
 * recreated by `eval:db`), so there is no per-object ownership bookkeeping. It refuses any database that is not a local
 * `keyif_ai_eval*`, twice: on the URL before connecting and on `current_database()` right after.
 */
export { TEMPLATE_KEYS };
export type { TemplateKey };

export const CATALOGUE_HASH_KEY = 'ai_eval_catalogue_hash';
const NAMESPACE = '6b1c5a52-7d0e-4f0e-9a43-0a1d5e7c2b10';

/** RFC 4122 UUIDv5: stable ids, so a rebuilt database has the same room and user ids every time. */
export function uuidV5(name: string, namespace = NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(ns).update(name).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const EVAL_USER_ID = uuidV5('user:eval');
export const roomIdOf = (key: RoomKey): string => uuidV5(`room:${key}`);

const SEED_ROOMS = resolve(__dirname, '../../../../../seed/rooms');
const HARD_ROOMS = resolve(__dirname, 'hard-rooms');
const HARDSUITE_ROOMS = resolve(__dirname, 'hardsuite-rooms');
export const loadFixture = (): CatalogueFixture => JSON.parse(readFileSync(resolve(__dirname, 'catalogue.fixture.json'), 'utf8')) as CatalogueFixture;

/** Throws when the committed file's stored hash does not match its content (an edit without regeneration). */
export function verifyFixtureHash(fixture: CatalogueFixture): string {
  const { hash, ...body } = fixture;
  const actual = fixtureContentHash(body);
  if (actual !== hash) throw new Error('catalogue fixture: stored hash does not match its content');
  return actual;
}

export interface EvalRoom<K extends RoomKey = RoomKey> { key: K; name: string; document: ReturnType<typeof RoomDocumentSchema.parse> }

function roomsFrom<K extends RoomKey>(dir: string, keys: readonly K[]): EvalRoom<K>[] {
  const index = JSON.parse(readFileSync(resolve(dir, 'index.json'), 'utf8')) as { key: K; name: string; file: string }[];
  return keys.map((key) => {
    const entry = index.find((e) => e.key === key);
    if (!entry) throw new Error(`room index has no ${key}`);
    return { key, name: entry.name, document: RoomDocumentSchema.parse(JSON.parse(readFileSync(resolve(dir, entry.file), 'utf8'))) };
  });
}

export const templateRooms = (): EvalRoom<TemplateKey>[] => roomsFrom(SEED_ROOMS, TEMPLATE_KEYS);
/** The three AI-07 E6 hard-probe rooms, normalised AI-05 drafts kept as drafted (1.2 m windows on purpose). */
export const hardRooms = (): EvalRoom<HardRoomKey>[] => roomsFrom(HARD_ROOMS, HARD_ROOM_KEYS);
/**
 * The 35 AI-07 E9 hard-suite rooms: the stored room documents of the judged hard-suite runs (AI-05 drafts as the API saved them,
 * read from the demo database), frozen so the harness never calls the room draft. `index.json` records each room's source text and run.
 */
export const hardSuiteRooms = (): EvalRoom<HardSuiteRoomKey>[] => roomsFrom(HARDSUITE_ROOMS, HARDSUITE_ROOM_KEYS);
/** Every room the eval database holds: the six templates, the hard probes and the hard-suite rooms. */
export const evalRooms = (): EvalRoom[] => [...templateRooms(), ...hardRooms(), ...hardSuiteRooms()];

/** Content hash of the hard-probe set (briefs and rooms): part of `config.hash` for hard runs, so an edit never reuses old cells. */
export const hardProbesHash = (): string => hashOf({ briefs: loadHardBriefs(), rooms: hardRooms() });
/** The same for the hard suite (`AI_EVAL_MATRIX=hardsuite`); the `hard` probes keep their own hash, so their old configs stay valid. */
export const hardSuiteHash = (): string => hashOf({ briefs: loadHardSuiteBriefs(), rooms: hardSuiteRooms() });

/**
 * Rooms a run needs that the eval database lacks or holds with another document (an eval database seeded before the hard probes,
 * or a room file edited since). Checked before any paid cell.
 */
export function roomSeedProblems(needed: readonly EvalRoom[], stored: ReadonlyMap<string, unknown>): string[] {
  return needed.flatMap((r) => {
    const doc = stored.get(roomIdOf(r.key));
    if (doc === undefined) return [`${r.key}: missing`];
    return hashOf(doc) === hashOf(r.document) ? [] : [`${r.key}: document differs`];
  });
}

export async function seedCatalogue(databaseUrl: string, fixture: CatalogueFixture = loadFixture()): Promise<{ products: number; hash: string }> {
  const db = parseEvalDatabaseUrl(databaseUrl);
  const hash = verifyFixtureHash(fixture);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: db.url }) });
  try {
    const current = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database() AS current_database`;
    assertCurrentDatabase(current[0]?.current_database);

    const plan = await prisma.planDefinition.create({ data: { audience: 'VENDOR', code: 'ai-eval-vendor', name: 'AI eval vendor plan', isDefault: false } });
    await prisma.user.create({
      data: { id: EVAL_USER_ID, email: 'ai-eval@eval.invalid', passwordHash: 'x', role: 'END_USER', name: 'Eval User', emailVerified: true },
    });
    for (const room of evalRooms()) {
      await prisma.room.create({
        data: {
          id: roomIdOf(room.key), userId: EVAL_USER_ID, name: room.name, source: room.document.source, originClass: room.document.originClass,
          floorPolygon: room.document.floorPolygon, ceilingHeight: room.document.ceilingHeight, document: room.document as never,
        },
      });
    }

    const vendorIds = new Map<string, string>();
    for (const v of fixture.vendors) {
      const userId = uuidV5(`vendor-user:${v.key}`);
      await prisma.user.create({ data: { id: userId, email: `vendor-${v.key}@eval.invalid`, passwordHash: 'x', role: 'VENDOR_USER', name: v.name, emailVerified: true } });
      const profile = await prisma.vendorProfile.create({
        data: { id: uuidV5(`vendor:${v.key}`), userId, companyName: v.name, slug: `ai-eval-${v.key}`, taxId: '0000000000', status: v.status, planId: plan.id },
      });
      vendorIds.set(v.key, profile.id);
    }

    const categories = new Map((await prisma.category.findMany({ select: { id: true, slug: true } })).map((c) => [c.slug, c.id]));
    for (const p of fixture.products) {
      const categoryId = categories.get(p.category);
      const vendorId = vendorIds.get(p.vendor);
      if (!categoryId || !vendorId) throw new Error(`seed: unknown category or vendor for ${p.slug}`);
      const data = {
        id: uuidV5(`product:${p.slug}`), vendorId, categoryId, name: p.name, slug: p.slug, price: p.price, currency: p.currency, kind: p.kind,
        width: p.width, depth: p.depth, height: p.height, anchorType: p.anchor, fixtureType: p.fixtureType, materials: p.materials,
        colours: p.colours, styleTags: p.styleTags, status: p.status, isBundle: p.isBundle,
      };
      if (p.kind === 'SURFACE') {
        // A SURFACE row and its spec must commit together (deferred consistency trigger).
        await prisma.$transaction(async (tx) => {
          await tx.product.create({ data: { ...data, surface: { create: { ...p.surface! } } } });
        });
        continue;
      }
      await prisma.product.create({
        data: {
          ...data,
          ...(p.opening ? { opening: { create: { openingType: p.opening.type, operation: p.opening.operation } } } : {}),
          variants: { create: p.variants.map((v, i) => ({ name: v.name, type: v.type, value: v.value, priceDelta: v.priceDelta, sortOrder: i })) },
        },
      });
      if (p.asset) {
        await prisma.asset3D.create({
          data: { productId: data.id, tier: 'TIER1_TEAM', sourceFormat: 'GLB', status: 'VALIDATED', isCurrent: true, version: p.asset.version, glbUrl: p.asset.glbUrl },
        });
      }
    }
    // The runner compares this with the committed fixture's hash and refuses a database built from another catalogue.
    await prisma.systemSetting.create({ data: { key: CATALOGUE_HASH_KEY, value: { hash } } });
    return { products: fixture.products.length, hash };
  } finally {
    await prisma.$disconnect();
  }
}
