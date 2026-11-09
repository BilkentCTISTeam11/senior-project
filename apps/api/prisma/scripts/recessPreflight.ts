/**
 * CV2-09a2 enable-step preflight (read-only). Before `RECESS_ENABLED` is turned on in an environment, lists
 * which stored designs would get NEW validation results: the same `validateScene` the server runs on
 * get/check/save, once with the gate off and once with it on, over every non-deleted design, diffed.
 * Typical new results: `base-height` BLOCK (an ordinary sink at the top whose product now resolves a depth),
 * `recess-depth`/`recess-shape` BLOCK (an unusable request), and the capability WARNING (D5) for a saved
 * sink whose root does not accept recess.
 *
 * Read-only by construction: the database handle given to the service is a facade that exposes only
 * `findMany` on room, design and product; any other access throws before a query is built. It never runs a
 * migration or a write, and prints the target database name before reading.
 *
 *   DATABASE_URL=postgresql://.../keyif_catalog_e2e pnpm --filter @keyif/api exec tsx prisma/scripts/recessPreflight.ts [--json] [--limit 20]
 */
import { config as loadEnv } from 'dotenv';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  modularBaselineOf,
  previousAnchorsOf,
  previousSurfaceBindingsOf,
  validateScene,
  type PlacementIssue,
  type ValidationResult,
} from '@keyif/scene-engine';
import { RoomDocumentSchema, SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { DesignsService } from '../../src/rooms/designs.service';
import { EmptyModularCatalogProvider } from '../../src/rooms/modular-catalog.provider';
import { PrismaClient } from '../../src/generated/prisma/client';
import type { AppConfigService } from '../../src/config/app-config.service';
import type { EntitlementsService } from '../../src/entitlements/entitlements.service';
import type { HomesService } from '../../src/homes/homes.service';
import type { PrismaService } from '../../src/prisma/prisma.service';

export interface PreflightDb {
  room: { findMany: (args: { select: { id: true; document: true } }) => Promise<{ id: string; document: unknown }[]> };
  design: {
    findMany: (args: {
      where: { deletedAt: null };
      select: { id: true; roomId: true; userId: true; scene: true };
      orderBy: { id: 'asc' };
    }) => Promise<{ id: string; roomId: string; userId: string; scene: unknown }[]>;
  };
  product: { findMany: (args: never) => Promise<unknown[]> };
}

/** Only these three reads exist on the facade; everything else (create, update, $executeRaw, ...) throws. */
export function readOnlyDb(db: PreflightDb): PrismaService {
  const allowed: Record<string, readonly string[]> = { room: ['findMany'], design: ['findMany'], product: ['findMany'] };
  const facade = new Proxy(
    {},
    {
      get(_t, model: string) {
        const methods = allowed[model];
        if (!methods) throw new Error(`recessPreflight is read-only: ${String(model)} is not available`);
        return new Proxy(
          {},
          {
            get(_m, method: string) {
              if (!methods.includes(method)) throw new Error(`recessPreflight is read-only: ${model}.${method} refused`);
              return (db as never as Record<string, Record<string, unknown>>)[model]![method];
            },
          },
        );
      },
    },
  );
  return facade as unknown as PrismaService;
}

const gateConfig = (enabled: boolean) => ({ get: (key: string) => (key === 'RECESS_ENABLED' ? enabled : undefined) }) as unknown as AppConfigService;

/** Stable identity of an issue, for the off/on diff. */
const keyOf = (i: PlacementIssue) => `${i.code}|${i.severity}|${String(i.details?.reason ?? i.details?.kind ?? '')}|${i.itemIds.join(',')}`;

export interface PreflightRow {
  designId: string;
  userId: string;
  severity: string;
  code: string;
  reason: string;
  itemIds: string[];
}
export interface PreflightReport {
  designs: number;
  designsWithNewIssues: number;
  skipped: { designId: string; error: string }[];
  counts: Record<string, number>;
  rows: PreflightRow[];
}

export async function runPreflight(db: PreflightDb): Promise<PreflightReport> {
  const safe = readOnlyDb(db);
  const off = new DesignsService(safe, {} as EntitlementsService, gateConfig(false), new EmptyModularCatalogProvider(), {} as HomesService);
  const on = new DesignsService(safe, {} as EntitlementsService, gateConfig(true), new EmptyModularCatalogProvider(), {} as HomesService);
  const rooms = new Map((await db.room.findMany({ select: { id: true, document: true } })).map((r) => [r.id, r.document]));
  const designs = await db.design.findMany({ where: { deletedAt: null }, select: { id: true, roomId: true, userId: true, scene: true }, orderBy: { id: 'asc' } });
  const report: PreflightReport = { designs: designs.length, designsWithNewIssues: 0, skipped: [], counts: {}, rows: [] };
  const evaluate = async (service: DesignsService, room: ReturnType<typeof RoomDocumentSchema.parse>, scene: SceneDocument): Promise<ValidationResult> => {
    const { dims, modular, visible } = await service.catalogFor(scene);
    // The saved scene is its own baseline, exactly as `get` evaluates a stored design. MOD-1a: the modular catalogue is
    // passed as on the server (the composition issues are the same with the gate off and on, so they cancel in the diff).
    const context = { room, visibleProductIds: visible };
    return validateScene(room, scene, dims, {
      previousAnchors: previousAnchorsOf(scene),
      previousSurfaceBindings: previousSurfaceBindingsOf(scene),
      modular,
      previousModular: modularBaselineOf(scene, modular, context),
      visibleProductIds: visible,
    });
  };
  for (const design of designs) {
    try {
      const document = rooms.get(design.roomId);
      if (document === undefined) throw new Error('room missing');
      const room = RoomDocumentSchema.parse(document);
      const scene = SceneDocumentSchema.parse(design.scene);
      if (!scene.items.some((i) => i.anchor === 'SURFACE')) continue; // recess needs a SURFACE guest
      const before = new Set((await evaluate(off, room, scene)).issues.map(keyOf));
      const fresh = (await evaluate(on, room, scene)).issues.filter((i) => !before.has(keyOf(i)));
      if (fresh.length) report.designsWithNewIssues++;
      for (const issue of fresh) {
        const reason = String(issue.details?.reason ?? issue.details?.kind ?? '');
        const label = `${issue.severity} ${issue.code}${reason ? ` ${reason}` : ''}`;
        report.counts[label] = (report.counts[label] ?? 0) + 1;
        report.rows.push({ designId: design.id, userId: design.userId, severity: issue.severity, code: issue.code, reason, itemIds: issue.itemIds });
      }
    } catch (error) {
      report.skipped.push({ designId: design.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return report;
}

export function databaseNameOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

async function main(): Promise<void> {
  loadEnv({ path: [resolve(__dirname, '../../.env'), resolve(__dirname, '../../../../.env')], quiet: true });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const args = process.argv.slice(2);
  const limit = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : 20;
  console.log(`recessPreflight (read-only) target database: ${databaseNameOf(url)}`);
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const report = await runPreflight(client as unknown as PreflightDb);
    if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`designs read: ${report.designs}, with new issues when the gate is on: ${report.designsWithNewIssues}, skipped: ${report.skipped.length}`);
      for (const [label, n] of Object.entries(report.counts).sort()) console.log(`  ${String(n).padStart(6)}  ${label}`);
      for (const row of report.rows.slice(0, limit)) console.log(`  design ${row.designId} user ${row.userId}: ${row.severity} ${row.code} ${row.reason} [${row.itemIds.join(', ')}]`);
      if (report.rows.length > limit) console.log(`  ... ${report.rows.length - limit} more (use --json or --limit)`);
      for (const s of report.skipped.slice(0, limit)) console.log(`  skipped ${s.designId}: ${s.error}`);
    }
  } finally {
    await client.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
