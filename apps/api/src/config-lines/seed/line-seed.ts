import { HttpException } from '@nestjs/common';
import {
  CONFIG_FINISH_KINDS,
  CONFIG_MODULE_CATEGORY_SLUGS,
  configPayloadVersionFor,
  isConfigModuleCategorySlug,
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  configLineOptionsChangeIssues,
  lineOptionsPriceIssues,
  RENODA_REFERENCE_CARD_V1,
  type ConfigLineOptions,
  type ConfigRevisionPayloadAny,
} from '@keyif/scene-schema';
import { Client } from 'pg';
import { adminMay } from '../../admin/admin-access';
import { type AuthUser } from '../../auth/auth.types';
import { isSuspended } from '../../auth/account-status';
import { Refusal } from '../../bootstrap/refusal';
import { AdminMemberStatus, Role, type Prisma } from '../../generated/prisma/client';
import { type PrismaService } from '../../prisma/prisma.service';
import { type ConfigLinesService } from '../config-lines.service';
import { resolvePayload, slotCategorySlugs, type SeedLineData, type SeedTemplate } from './line-data';

/** Serialises seed runs on one database (session-level, held by a dedicated connection for the whole run). */
export const SEED_LOCK_KEY = 'keyif:config-line-seed';

export interface LineSeedOptions {
  /** The acting admin (audit actor); must be an active ADMIN that may write the catalogue area. */
  actorEmail: string;
  /** Write; without it the run is a dry run that reads only. */
  apply: boolean;
  /** Move the line from DRAFT to ACTIVE after its templates (an explicit, separate step). */
  activate: boolean;
  /** Refuse unless `current_database()` equals this. */
  expectDatabase: string;
  /**
   * Revert a seed template whose current payload or default size differs from the data (one revision each). Off by
   * default: on a live database such a difference is an admin edit, so it is reported as a note and kept.
   */
  reviseTemplates?: boolean;
}

export interface LineSeedDeps {
  prisma: PrismaService;
  lines: ConfigLinesService;
  /** The connection string of the database the services use (for the advisory lock connection). */
  databaseUrl: string;
}

/** One planned write. The dry run prints exactly these. */
export type SeedWrite =
  | { op: 'line.create'; slug: string; status: 'DRAFT' }
  | { op: 'line.options'; added: string[]; hidden: string[] }
  | { op: 'line.carcass'; before: unknown; after: unknown }
  | { op: 'template.create'; seedKey: string; moduleType: string; size: [number, number, number] }
  | { op: 'template.revise'; seedKey: string; productId: string; baseRev: number; changes: ('payload' | 'size')[] }
  | { op: 'line.activate'; from: 'DRAFT' };

export interface SeedPlan {
  database: string;
  dataVersion: number;
  /** The server (host:port, never credentials) the run reached, next to the database name. */
  server: string;
  /** The line as the plan read it; `contentVersion` is the base of the first line PATCH (compare-and-set). */
  line: { slug: string; id: string | null; status: string | null; contentVersion: number | null };
  writes: SeedWrite[];
  /** Differences the seed leaves alone on purpose (admin edits, extra rows), never written. */
  notes: string[];
}

export interface SeedResult {
  plan: SeedPlan;
  applied: boolean;
  lineId: string | null;
}

// ───────────────────────── preconditions ─────────────────────────

interface Preconditions {
  actor: AuthUser;
  categoryIds: Map<string, string>;
}

/** Read-only; every failure is collected so one run names all of them. Nothing has been written when this throws. */
export async function checkPreconditions(prisma: PrismaService, data: SeedLineData, actorEmail: string): Promise<Preconditions> {
  const problems: string[] = [];

  // Bootstrap plans: registration needs one default per audience; the platform line owner gets vendor_free (ensurePlatformLineOwner).
  for (const audience of ['END_USER', 'VENDOR'] as const) {
    const defaults = await prisma.planDefinition.count({ where: { audience, isDefault: true } });
    if (defaults !== 1) problems.push(`plans: ${defaults} default ${audience} plans, expected 1 (run the bootstrap first)`);
  }
  if (!(await prisma.planDefinition.findUnique({ where: { code: 'vendor_free' }, select: { id: true } })))
    problems.push('plans: vendor_free is missing (run the bootstrap first)');

  // The template leaf of the line's kind (CV3-09 R4): mutfak-modulu for a kitchen line, dolap-modulu for a storage line.
  const leafSlug = CONFIG_MODULE_CATEGORY_SLUGS[data.line.kind];
  const leaf = await prisma.category.findUnique({ where: { slug: leafSlug }, select: { id: true, _count: { select: { children: true } } } });
  if (!leaf) problems.push(`category: the ${leafSlug} leaf is missing (migration ${data.line.kind === 'STORAGE' ? '20261204120100' : '20261030120100'})`);
  else if (leaf._count.children) problems.push(`category: ${leafSlug} is not a leaf`);

  // Appliance categories named by the slots: present, leaves, visible, not the module leaf (as the revision write checks).
  const slugs = slotCategorySlugs(data);
  const rows = await prisma.category.findMany({
    where: { slug: { in: slugs } },
    select: { id: true, slug: true, status: true, _count: { select: { children: true } }, parent: { select: { status: true, parent: { select: { status: true } } } } },
  });
  const categoryIds = new Map<string, string>();
  for (const slug of slugs) {
    const c = rows.find((r) => r.slug === slug);
    if (!c) problems.push(`category: appliance category "${slug}" is missing`);
    else if (c._count.children) problems.push(`category: appliance category "${slug}" is not a leaf`);
    else if (isConfigModuleCategorySlug(c.slug)) problems.push(`category: "${slug}" is the reserved module leaf`);
    else if ([c.status, c.parent?.status, c.parent?.parent?.status].includes('HIDDEN')) problems.push(`category: appliance category "${slug}" is hidden`);
    else categoryIds.set(slug, c.id);
  }

  const email = actorEmail.trim().toLowerCase();
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, role: true, status: true, suspendedUntil: true, deletedAt: true, adminMember: { select: { role: true, status: true } } },
  });
  let actor: AuthUser | null = null;
  if (!user || user.role !== Role.ADMIN) problems.push('actor: --actor-email is not an admin account');
  else if (user.deletedAt || isSuspended(user)) problems.push('actor: the admin account is deleted or suspended');
  else if (user.adminMember?.status !== AdminMemberStatus.ACTIVE) problems.push('actor: the admin membership is not active');
  else if (!adminMay(user.adminMember.role, ['catalog'], 'POST')) problems.push(`actor: role ${user.adminMember.role} may not author the catalogue`);
  else actor = { id: user.id, email: user.email, role: user.role, adminRole: user.adminMember.role };

  if (problems.length || !actor) throw new Refusal(`Preconditions failed; nothing was written:\n  - ${problems.join('\n  - ')}`);
  return { actor, categoryIds };
}

// ───────────────────────── plan ─────────────────────────

/** JSON with sorted object keys, so equal documents compare equal whatever their key order (as the service compares). */
export const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

/**
 * The line options after the seed: add only. Stored entries are kept as they are (labels and `hidden` belong to the
 * admins); an entry the data marks `hidden` is hidden; entries the data lacks are kept and reported. A stored entry
 * whose frozen fields (colour, material key, tier) differ from the data is a conflict: the line catalogue is add/hide
 * only (`configLineOptionsChangeIssues`), so that needs a new line, never a workaround.
 */
export function mergeLineOptions(stored: ConfigLineOptions, data: ConfigLineOptions) {
  const added: string[] = [];
  const hidden: string[] = [];
  const notes: string[] = [];
  const next = {} as ConfigLineOptions;
  const candidate = {} as ConfigLineOptions;
  for (const kind of CONFIG_FINISH_KINDS) {
    const wanted = new Map(data[kind].map((o) => [o.id, o]));
    next[kind] = stored[kind].map((entry) => {
      const d = wanted.get(entry.id);
      if (!d) {
        notes.push(`option ${kind}.${entry.id}: not in the data; kept`);
        return entry;
      }
      if (d.labelTr !== entry.labelTr || d.labelEn !== entry.labelEn) notes.push(`option ${kind}.${entry.id}: labels differ from the data; the line's labels kept`);
      if (d.hidden && !entry.hidden) {
        hidden.push(`${kind}.${entry.id}`);
        return { ...entry, hidden: true };
      }
      if (!d.hidden && entry.hidden) notes.push(`option ${kind}.${entry.id}: hidden on the line; kept hidden`);
      return entry;
    });
    // The data's values with the stored labels and flag: any remaining difference is a frozen field.
    candidate[kind] = stored[kind].map((entry) => {
      const d = wanted.get(entry.id);
      if (!d) return entry;
      const { hidden: _h, ...rest } = d;
      return { ...rest, labelTr: entry.labelTr, labelEn: entry.labelEn, ...(entry.hidden !== undefined ? { hidden: entry.hidden } : {}) };
    });
    const have = new Set(stored[kind].map((o) => o.id));
    for (const d of data[kind])
      if (!have.has(d.id)) {
        added.push(`${kind}.${d.id}`);
        next[kind].push(d);
      }
  }
  const conflicts = configLineOptionsChangeIssues(stored, candidate).map((i) => `option ${i.path}: ${i.code} in the data (colour, material key and tier are frozen; write a new line)`);
  conflicts.push(...lineOptionsPriceIssues(next, RENODA_REFERENCE_CARD_V1).map((i) => `option ${i.path}: ${i.code} (price shape; see the reference card)`));
  return { next, added, hidden, notes, conflicts };
}


type TemplateRow = {
  productId: string;
  seedKey: string | null;
  moduleType: string;
  currentRev: number;
  product: { name: string; width: number; height: number; depth: number; deletedAt: Date | null };
  currentRevision: { payloadVersion: number; payload: Prisma.JsonValue };
};

/** The plan plus what the apply needs and the printout leaves out (resolved payloads, the planned option catalogue). */
type InternalPlan = SeedPlan & { payloads: Map<string, ConfigRevisionPayloadAny>; lineOptions: ConfigLineOptions | null };

/** Host and port of a connection string, never its credentials. */
export function serverOf(databaseUrl: string): string {
  try {
    const url = new URL(databaseUrl);
    return `${url.hostname}:${url.port || '5432'}`;
  } catch {
    return '?';
  }
}

/** Reads the line and its templates and decides every write; conflicts refuse the whole run before any write. */
export async function planLineSeed(
  prisma: PrismaService,
  data: SeedLineData,
  categoryIds: ReadonlyMap<string, string>,
  target: { database: string; server: string },
  options: { activate: boolean; reviseTemplates?: boolean },
): Promise<InternalPlan> {
  const writes: SeedWrite[] = [];
  const notes: string[] = [];
  const conflicts: string[] = [];
  const idOf = (slug: string) => {
    const id = categoryIds.get(slug);
    if (!id) throw new Refusal(`category "${slug}" was not resolved`);
    return id;
  };
  const payloads = new Map(data.templates.map((t) => [t.seedKey, resolvePayload(t, idOf)]));
  const sizeOf = (t: SeedTemplate): [number, number, number] => [t.width, t.height, t.depth];
  const base = { ...target, dataVersion: data.version, payloads };

  const line = await prisma.configLine.findUnique({
    where: { slug: data.line.slug },
    select: { id: true, name: true, kind: true, status: true, ownerKind: true, options: true, carcassDefaults: true, contentVersion: true },
  });
  if (!line) {
    writes.push({ op: 'line.create', slug: data.line.slug, status: 'DRAFT' });
    for (const t of data.templates) writes.push({ op: 'template.create', seedKey: t.seedKey, moduleType: t.moduleType, size: sizeOf(t) });
    if (options.activate) writes.push({ op: 'line.activate', from: 'DRAFT' });
    else notes.push('line: stays DRAFT (pass --activate to publish it)');
    return { ...base, line: { slug: data.line.slug, id: null, status: null, contentVersion: null }, writes, notes, lineOptions: null };
  }

  if (line.ownerKind !== 'PLATFORM') conflicts.push(`line ${data.line.slug}: owned by a vendor, not the platform`);
  if (line.kind !== data.line.kind) conflicts.push(`line ${data.line.slug}: kind ${line.kind}, the data says ${data.line.kind}`);
  if (line.name !== data.line.name.trim()) notes.push(`line: name "${line.name}" differs from the data; kept`);

  let lineOptions: ConfigLineOptions | null = null;
  const storedOptions = ConfigLineOptionsSchema.safeParse(line.options);
  if (!storedOptions.success) conflicts.push('line: the stored option catalogue does not parse');
  else {
    const merged = mergeLineOptions(storedOptions.data, data.line.options);
    conflicts.push(...merged.conflicts);
    notes.push(...merged.notes);
    if (merged.added.length || merged.hidden.length) {
      writes.push({ op: 'line.options', added: merged.added, hidden: merged.hidden });
      lineOptions = merged.next;
    }
  }

  const storedCarcass = ConfigLineCarcassDefaultsSchema.safeParse(line.carcassDefaults);
  if (!storedCarcass.success || stableJson(storedCarcass.data) !== stableJson(data.line.carcassDefaults)) {
    // CV3-02a §8: frozen once the line leaves DRAFT; a change then needs a new line, never a workaround.
    if (line.status !== 'DRAFT') conflicts.push(`line ${data.line.slug}: carcass defaults differ from the data and are frozen (status ${line.status}); write a new line`);
    else writes.push({ op: 'line.carcass', before: line.carcassDefaults, after: data.line.carcassDefaults });
  }

  const rows: TemplateRow[] = await prisma.productConfigTemplate.findMany({
    where: { lineId: line.id },
    orderBy: [{ createdAt: 'asc' }, { productId: 'asc' }],
    select: {
      productId: true, seedKey: true, moduleType: true, currentRev: true,
      product: { select: { name: true, width: true, height: true, depth: true, deletedAt: true } },
      currentRevision: { select: { payloadVersion: true, payload: true } },
    },
  });
  const bySeedKey = new Map(rows.flatMap((r) => (r.seedKey ? [[r.seedKey, r] as const] : [])));
  for (const t of data.templates) {
    const row = bySeedKey.get(t.seedKey);
    if (!row) {
      writes.push({ op: 'template.create', seedKey: t.seedKey, moduleType: t.moduleType, size: sizeOf(t) });
      continue;
    }
    if (row.moduleType !== t.moduleType) {
      conflicts.push(`template ${t.seedKey}: module type ${row.moduleType}, the data says ${t.moduleType} (immutable; write a new template)`);
      continue;
    }
    if (row.product.deletedAt) {
      notes.push(`template ${t.seedKey}: its product was deleted by an admin; left alone`);
      continue;
    }
    if (row.product.name !== t.name) notes.push(`template ${t.seedKey}: name "${row.product.name}" differs from the data; kept`);
    const changes: ('payload' | 'size')[] = [];
    if (row.currentRevision.payloadVersion !== configPayloadVersionFor(t.moduleType) || stableJson(row.currentRevision.payload) !== stableJson(payloads.get(t.seedKey)))
      changes.push('payload');
    if (row.product.width !== t.width || row.product.height !== t.height || row.product.depth !== t.depth) changes.push('size');
    if (!changes.length) continue;
    // Review finding 1: on a live line a difference is an admin edit; reverting it is an explicit operator decision.
    if (options.reviseTemplates) writes.push({ op: 'template.revise', seedKey: t.seedKey, productId: row.productId, baseRev: row.currentRev, changes });
    else notes.push(`template ${t.seedKey}: current revision ${row.currentRev} differs from the data (${changes.join(', ')}); kept (pass --revise-templates to revert it)`);
  }
  const known = new Set(data.templates.map((t) => t.seedKey));
  for (const r of rows)
    if (!r.seedKey) notes.push(`template ${r.productId}: authored in the admin (no seed key); kept`);
    else if (!known.has(r.seedKey)) notes.push(`template ${r.seedKey}: not in the data; kept (the seed never deletes)`);

  if (options.activate) {
    if (line.status === 'DRAFT') writes.push({ op: 'line.activate', from: 'DRAFT' });
    else if (line.status === 'HIDDEN') notes.push('line: HIDDEN by an admin; --activate leaves it hidden');
  } else if (line.status === 'DRAFT') notes.push('line: stays DRAFT (pass --activate to publish it)');

  if (conflicts.length) throw new Refusal(`The line data conflicts with the database; nothing was written:\n  - ${conflicts.join('\n  - ')}`);
  return { ...base, line: { slug: data.line.slug, id: line.id, status: line.status, contentVersion: line.contentVersion }, writes, notes, lineOptions };
}

// ───────────────────────── apply ─────────────────────────

const isLineVersionConflict = (error: unknown) =>
  error instanceof HttpException && (error.getResponse() as { code?: string } | null)?.code === 'CONFIG_LINE_VERSION_CONFLICT';

/**
 * Executes the plan through `ConfigLinesService` (audit, feasibility, moderation and the DB triggers all apply). The
 * plan is the contract (review finding 4): the line PATCHes start from the planned `contentVersion` and write the
 * planned option catalogue, so a line changed since the plan read fails the compare-and-set and the run stops.
 * `assertLocked` runs before every write (review finding 2).
 */
async function applyPlan(
  { lines }: LineSeedDeps,
  data: SeedLineData,
  plan: InternalPlan,
  actor: AuthUser,
  assertLocked: () => void,
): Promise<string> {
  let lineId = plan.line.id;
  let contentVersion = plan.line.contentVersion;
  const template = (seedKey: string) => data.templates.find((t) => t.seedKey === seedKey)!;
  const lineUpdate: { options?: Record<string, unknown>; carcassDefaults?: Record<string, unknown> } = {};
  const patchLine = async (dto: { options?: Record<string, unknown>; carcassDefaults?: Record<string, unknown>; status?: 'ACTIVE' }) => {
    assertLocked();
    try {
      contentVersion = (await lines.updateLine(lineId!, { contentVersion: contentVersion!, ...dto }, actor)).contentVersion;
    } catch (error) {
      if (isLineVersionConflict(error))
        throw new Refusal(`The line ${plan.line.slug} changed after the plan was read (409 CONFIG_LINE_VERSION_CONFLICT); nothing more was written. Run the dry run again.`);
      throw error;
    }
  };
  // Options and carcass go in one PATCH (one content version), before any template is judged against the carcass.
  const flushLine = async () => {
    if (!Object.keys(lineUpdate).length) return;
    await patchLine({ ...lineUpdate });
    delete lineUpdate.options;
    delete lineUpdate.carcassDefaults;
  };
  for (const w of plan.writes) {
    switch (w.op) {
      case 'line.create': {
        assertLocked();
        const created = await lines.createLine({ slug: data.line.slug, name: data.line.name, kind: data.line.kind, options: data.line.options, carcassDefaults: data.line.carcassDefaults }, actor);
        lineId = created.id;
        contentVersion = created.contentVersion;
        break;
      }
      case 'line.options':
        lineUpdate.options = plan.lineOptions!;
        break;
      case 'line.carcass':
        lineUpdate.carcassDefaults = data.line.carcassDefaults;
        break;
      case 'template.create': {
        await flushLine();
        assertLocked();
        const t = template(w.seedKey);
        await lines.createTemplate(lineId!, { name: t.name, moduleType: t.moduleType, width: t.width, height: t.height, depth: t.depth, payload: plan.payloads.get(w.seedKey)! as unknown as Record<string, unknown> }, actor, { seedKey: w.seedKey });
        break;
      }
      case 'template.revise': {
        await flushLine();
        assertLocked();
        const t = template(w.seedKey);
        await lines.createRevision(w.productId, { baseRev: w.baseRev, payload: plan.payloads.get(w.seedKey)! as unknown as Record<string, unknown>, width: t.width, height: t.height, depth: t.depth }, actor);
        break;
      }
      case 'line.activate':
        await flushLine();
        await patchLine({ status: 'ACTIVE' });
        break;
    }
  }
  await flushLine();
  return lineId!;
}

/** Waits for a stuck holder at most this long (review finding 3); advisory lock waits honour `lock_timeout`. */
export const SEED_LOCK_TIMEOUT = '60s';

interface SeedLock {
  /** Throws when the lock connection was lost: the server freed the lock with it, so no further write is protected. */
  assertLocked: () => void;
  release: () => Promise<void>;
}

/** Holds the session-level advisory lock on its own connection. */
async function acquireSeedLock(databaseUrl: string, database: string): Promise<SeedLock> {
  const client = new Client({ connectionString: databaseUrl });
  let lost: Error | null = null;
  client.on('error', (error) => {
    lost = error;
  });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string }>('SELECT current_database() AS db');
    if (rows[0]?.db !== database) throw new Refusal(`The lock connection reached "${rows[0]?.db}", expected "${database}"; nothing was written`);
    await client.query(`SET lock_timeout = '${SEED_LOCK_TIMEOUT}'`);
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [SEED_LOCK_KEY]);
  } catch (error) {
    await client.end().catch(() => undefined);
    if ((error as { code?: unknown }).code === '55P03')
      throw new Refusal(`Another config-line seed run has held the seed lock for over ${SEED_LOCK_TIMEOUT}; nothing was written. Re-run when it has finished.`);
    throw error;
  }
  return {
    assertLocked: () => {
      if (lost) throw new Refusal('The seed lock connection was lost; the writes so far are committed one by one. Re-run (dry run first).');
    },
    // Unlock errors are ignored: ending the session frees the lock anyway, and the run's own error must stay visible.
    release: async () => {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [SEED_LOCK_KEY]).catch(() => undefined);
      await client.end().catch(() => undefined);
    },
  };
}

/**
 * CV3-02 §11 / F7: the idempotent line seed. Order: database guard → preconditions (read-only) → advisory lock (apply
 * only) → plan from the state read under the lock → writes through the service. A dry run reads only.
 */
export async function runLineSeed(
  deps: LineSeedDeps,
  data: SeedLineData,
  options: LineSeedOptions,
  log: (line: string) => void = () => undefined,
): Promise<SeedResult> {
  const server = serverOf(deps.databaseUrl);
  const rows = await deps.prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  const database = rows[0]?.db ?? '?';
  if (database !== options.expectDatabase)
    throw new Refusal(`Connected to database "${database}" on ${server}, expected "${options.expectDatabase}"; nothing was written`);
  log(`config-line seed: database=${database} server=${server} mode=${options.apply ? 'apply' : 'dry-run'} line=${data.line.slug} v${data.version}${options.reviseTemplates ? ' revise-templates' : ''}`);
  const { actor, categoryIds } = await checkPreconditions(deps.prisma, data, options.actorEmail);
  log(`preconditions: ok (plans, ${CONFIG_MODULE_CATEGORY_SLUGS[data.line.kind]}, ${categoryIds.size} appliance categories, actor ${actor.adminRole})`);
  const lock = options.apply ? await acquireSeedLock(deps.databaseUrl, database) : null;
  try {
    const plan = await planLineSeed(deps.prisma, data, categoryIds, { database, server }, options);
    const { payloads: _payloads, lineOptions: _lineOptions, ...printable } = plan;
    // The planned writes as JSON, one per line, then the differences left alone.
    log(
      `plan: ${database} on ${server}, line ${plan.line.slug} ${plan.line.id ? `${plan.line.id} (${plan.line.status}, contentVersion ${plan.line.contentVersion})` : '(new)'}, ${plan.writes.length} writes`,
    );
    for (const w of plan.writes) log(`  ${JSON.stringify(w)}`);
    for (const note of plan.notes) log(`  note: ${note}`);
    if (!options.apply || !plan.writes.length) {
      log(options.apply ? 'nothing to do' : `dry run: ${plan.writes.length} writes planned, nothing written (pass --apply)`);
      return { plan: printable, applied: false, lineId: plan.line.id };
    }
    const lineId = await applyPlan(deps, data, plan, actor, lock!.assertLocked);
    const count = (op: SeedWrite['op']) => plan.writes.filter((w) => w.op === op).length;
    log(
      `applied: line ${count('line.create') ? 'created' : 'kept'} (${lineId}), ${count('template.create')} templates created, ` +
        `${count('template.revise')} revised, options ${count('line.options') ? 'updated' : 'unchanged'}, ` +
        `carcass ${count('line.carcass') ? 'updated' : 'unchanged'}, ${count('line.activate') ? 'activated' : 'status unchanged'}`,
    );
    return { plan: printable, applied: true, lineId };
  } finally {
    await lock?.release();
  }
}

/** Refusals print as is; service errors (HttpException) print their code, message and details; anything else is withheld. */
export function describeSeedError(error: unknown): string {
  if (error instanceof Refusal) return error.message;
  if (error instanceof HttpException) return JSON.stringify(error.getResponse());
  const code = (error as { code?: unknown } | null)?.code;
  const name = error instanceof Error ? error.name : typeof error;
  return `${name}${typeof code === 'string' ? ` ${code}` : ''} (details withheld; see the server logs of the database)`;
}
