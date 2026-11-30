import type { PrismaClient } from '../generated/prisma/client';
import {
  adminFromEnv,
  assertAdminAcceptable,
  assertAdminTarget,
  ensureAdmin,
  type AdminInput,
} from './admin';
import { assertOneDefaultPerAudience, seedPlans } from './plans';
import { Refusal } from './refusal';
import { findRoomTemplatesDir, seedRoomTemplates } from './roomTemplates';

/**
 * Production-safe bootstrap of a fresh database (after `prisma migrate deploy`). Seeds exactly:
 *  - the plan definitions (create-only by default),
 *  - the room templates (database rows only),
 *  - the admin account, only with `--create-admin` (then ADMIN_EMAIL and ADMIN_PASSWORD are read; without the flag they
 *    are ignored, whatever they hold).
 * It seeds no catalogue, vendors, products or demo users, and never opens a storage or Redis connection.
 * Categories, placement rules, placement types and policies come from migrations; settings and home modules are
 * created by admins (a missing setting reads as its default, no home module means an empty home page).
 */
export interface BootstrapOptions {
  /** Overwrite existing plan rows with the code's values (default: leave them, they may have been edited by an admin). */
  syncPlans?: boolean;
  /** Skip the room templates. */
  rooms?: boolean;
  /** Create the SUPER_ADMIN from ADMIN_EMAIL / ADMIN_PASSWORD. */
  createAdmin?: boolean;
  /** Refuse (before any write) unless `current_database()` equals this. */
  expectDatabase?: string;
  /** Directory with the template JSON files; default: found next to the checkout or the image. */
  roomsDir?: string;
}

export interface BootstrapSummary {
  database: string;
  plans: { created: string[]; updated: string[]; kept: string[] };
  roomTemplates: { templates: number; openings: number } | 'skipped';
  admin: 'created' | 'existing' | 'not requested';
}

/** Pure part of the preflight (no database). */
export function preflightInputs(env: NodeJS.ProcessEnv, options: BootstrapOptions) {
  let admin: AdminInput | null = null;
  if (options.createAdmin) {
    admin = adminFromEnv(env);
    assertAdminAcceptable(admin);
  }
  let roomsDir: string | null = null;
  if (options.rooms !== false) {
    roomsDir = options.roomsDir ?? findRoomTemplatesDir();
    if (!roomsDir)
      throw new Refusal('Room templates not found (assets/rooms); fix the image or pass --no-rooms');
  }
  return { admin, roomsDir };
}

/** Every refusal is decided here, with read-only queries, before the first write. */
export async function preflight(
  prisma: Pick<PrismaClient, 'user' | '$queryRaw'>,
  env: NodeJS.ProcessEnv,
  options: BootstrapOptions,
) {
  const inputs = preflightInputs(env, options);
  const rows = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  const database = rows[0]?.db ?? '?';
  if (options.expectDatabase !== undefined && options.expectDatabase !== database)
    throw new Refusal(
      `Connected to database "${database}", expected "${options.expectDatabase}"; nothing was written`,
    );
  if (inputs.admin) await assertAdminTarget(prisma, inputs.admin);
  return { ...inputs, database };
}

export async function runBootstrap(
  prisma: PrismaClient,
  env: NodeJS.ProcessEnv,
  options: BootstrapOptions = {},
  onTarget: (database: string) => void = () => undefined,
): Promise<BootstrapSummary> {
  const { admin, roomsDir, database } = await preflight(prisma, env, options);
  onTarget(database);
  const plans = await seedPlans(prisma, options.syncPlans ? 'sync' : 'create-only', env);
  await assertOneDefaultPerAudience(prisma);
  const roomTemplates = roomsDir ? await seedRoomTemplates(prisma, roomsDir) : 'skipped';
  const adminResult = admin ? await ensureAdmin(prisma, admin) : 'not requested';
  return { database, plans, roomTemplates, admin: adminResult };
}
