/**
 * Task 63 deploy check: how many live designs would become unsavable once a wall-vs-wall `ITEM_OVERLAP` is a BLOCK.
 *
 * READ-ONLY. This script performs no writes of any kind: it only runs SELECTs (Prisma find* calls). Three guards:
 *   1. the connection sets `default_transaction_read_only=on`, so PostgreSQL itself refuses any write;
 *   2. every Prisma model delegate is wrapped so that anything other than a find call or count throws before it is sent;
 *   3. `$transaction`, `$executeRaw*` and `$queryRawUnsafe` throw.
 * The database comes from `DATABASE_URL` only (a dotenv file is read when the variable is unset). No migrations, no seeds.
 *
 * Fidelity: it calls the server's own `DesignsService.catalogFor` / `normalise` / `evaluate`, with the same arguments
 * as `DesignsService.save` for an unchanged re-save (stored scene = submitted scene), so dims, placement rules, soft-host
 * fields, recess, templates, the modular catalogue and kitchen runs all come from the production code path.
 * Differences from a real save (not exercised here): `assertSceneCapabilities`/`assertFeatures` (feature-flag 422s),
 * `assertProductRules`, the placement quota, and the 61-H re-check under the room lock. `RECESS_ENABLED` is read from
 * the environment like the server does (default false) and printed; set it to what the target environment runs.
 * Output carries design ids, product names and category slugs only; never emails or user data.
 *
 * Run: pnpm --filter @keyif/api exec tsx prisma/scripts/countWallOverlapDesigns.ts   (or `pnpm --filter @keyif/api count-wall-overlap`)
 */
import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import type { PlacementIssue } from '@keyif/scene-engine';
import { PrismaClient } from '../../src/generated/prisma/client';
import { envSchema } from '../../src/config/env.schema';
import { DesignsService } from '../../src/rooms/designs.service';
import { DbModularCatalogProvider } from '../../src/rooms/modular-catalog.provider';
import type { PrismaService } from '../../src/prisma/prisma.service';
import type { AppConfigService } from '../../src/config/app-config.service';
import type { EntitlementsService } from '../../src/entitlements/entitlements.service';
import type { HomesService } from '../../src/homes/homes.service';

const BATCH = 100;
const SAMPLE = 20;
const FAIL_SAMPLE = 5;
const READS = new Set(['findMany', 'findFirst', 'findUnique', 'findFirstOrThrow', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy']);

/** Wrap the client: model delegates expose reads only; raw/transaction writers throw. */
function readOnly(client: PrismaClient): PrismaService {
  const deny = (what: string) => () => { throw new Error(`read-only script: ${what} is forbidden`); };
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (prop === '$transaction' || prop === '$executeRaw' || prop === '$executeRawUnsafe' || prop === '$queryRawUnsafe')
        return deny(String(prop));
      if (typeof prop === 'string' && !prop.startsWith('$') && value && typeof value === 'object')
        return new Proxy(value as object, {
          get(model, op) {
            const fn = Reflect.get(model, op) as unknown;
            if (typeof op === 'string' && !READS.has(op)) return deny(`${prop}.${op}`);
            return typeof fn === 'function' ? (fn as (...a: unknown[]) => unknown).bind(model) : fn;
          },
        });
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as unknown as PrismaService;
}

async function main() {
  loadEnv({ path: ['.env', '../../.env'], quiet: true });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const recess = envSchema.shape.RECESS_ENABLED.parse(process.env.RECESS_ENABLED);
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url, options: '-c default_transaction_read_only=on' }),
    log: ['error'],
  });
  const prisma = readOnly(client);
  const config = { get: (key: string) => (key === 'RECESS_ENABLED' ? recess : false) } as unknown as AppConfigService;
  const svc = new DesignsService(prisma, null as unknown as EntitlementsService, config, new DbModularCatalogProvider(prisma), {} as HomesService);

  const stats = {
    total: 0, failed: 0, wallOverlap: 0, anyBlock: 0, onlyTask63: 0, warnOnlyOverlapKinds: 0,
  };
  const failures: { id: string; error: string }[] = [];
  const byCode = new Map<string, number>();
  const only63ByCode = new Map<string, number>();
  const samples: string[] = [];
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const isWall = (i: PlacementIssue) => i.code === 'ITEM_OVERLAP' && i.severity === 'BLOCK' && (i.details as { kind?: string } | undefined)?.kind === 'wall';

  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.design.findMany({
      where: { deletedAt: null },
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true, roomId: true, scene: true },
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1]!.id;
    const rooms = new Map(
      (await prisma.room.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.roomId))] } }, select: { id: true, document: true } }))
        .map((r) => [r.id, r.document] as const),
    );
    for (const row of rows) {
      stats.total++;
      try {
        const doc = rooms.get(row.roomId);
        if (doc === undefined) throw new Error('room missing');
        const roomDoc = RoomDocumentSchema.parse(doc);
        const stored = SceneDocumentSchema.parse(row.scene);
        // As `DesignsService.save` with an unchanged scene: stored = submitted.
        const catalogue = await svc.catalogFor(stored, undefined, { templates: true, stored });
        const scene = svc.normalise(roomDoc, stored, catalogue, stored);
        const { validation, dims } = await svc.evaluate(row.roomId, scene, stored, undefined, catalogue, roomDoc);
        const blocks = validation.issues.filter((i) => i.severity === 'BLOCK');
        const wall = blocks.filter(isWall);
        if (wall.length) stats.wallOverlap++;
        if (blocks.length) {
          stats.anyBlock++;
          for (const code of new Set(blocks.map((b) => b.code))) bump(byCode, code);
        }
        if (wall.length && wall.length === blocks.length) {
          stats.onlyTask63++;
          bump(only63ByCode, 'ITEM_OVERLAP(wall)');
        }
        if (wall.length && samples.length < SAMPLE) {
          const byId = new Map(scene.items.map((it) => [it.id, it]));
          const label = (id: string) => {
            const it = byId.get(id);
            const d = it ? dims.get(it.productId) : undefined;
            return `${d?.name ?? '?'} [${d?.categorySlug ?? '?'}] w${it?.wallIndex} x=${it?.position.x.toFixed(2)} z=${it?.position.z.toFixed(2)} y=${it?.position.y.toFixed(2)} h=${d?.height.toFixed(2)}${it?.compositionId ? ' comp' : ''}`;
          };
          samples.push(`${row.id}  (${wall.length} pair${wall.length > 1 ? 's' : ''}; ${wall.length === blocks.length ? 'only task-63 BLOCKs' : 'also other BLOCKs'})\n` +
            wall.slice(0, 3).map((w) => `    ${label(w.itemIds[0]!)}  <->  ${label(w.itemIds[1]!)}`).join('\n'));
        }
      } catch (e) {
        stats.failed++;
        if (failures.length < FAIL_SAMPLE) failures.push({ id: row.id, error: `${(e as Error)?.constructor?.name}: ${String((e as Error)?.message).slice(0, 100)}` });
      }
    }
  }

  const fmt = (m: Map<string, number>) => (m.size ? [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `    ${k}: ${v}`).join('\n') : '    (none)');
  console.log(`RECESS_ENABLED=${recess} (from env; default false)`);
  console.log(`designs checked (non-deleted):                    ${stats.total - stats.failed} of ${stats.total}`);
  console.log(`designs that failed to load/validate:             ${stats.failed}`);
  for (const f of failures) console.log(`    ${f.id}  ${f.error}`);
  console.log(`designs with >=1 wall-wall ITEM_OVERLAP BLOCK:    ${stats.wallOverlap}`);
  console.log(`designs with ANY BLOCK issue:                     ${stats.anyBlock}`);
  console.log('  by issue code (designs having it):');
  console.log(fmt(byCode));
  console.log(`designs whose BLOCKs exist ONLY because of task 63: ${stats.onlyTask63}`);
  console.log('  (task 63 raises only ITEM_OVERLAP kind=wall as a new BLOCK; soft-host ANCHOR_SURFACE rules were relaxed, wall-floor is a WARNING)');
  console.log(fmt(only63ByCode));
  console.log(`sample of affected designs (up to ${SAMPLE}):`);
  for (const s of samples) console.log(`  ${s}`);
  await client.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
