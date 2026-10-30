import { HttpException } from '@nestjs/common';
import {
  CONFIG_FINISH_KINDS,
  CONFIG_MODULE_CATEGORY_SLUG,
  CONFIG_PAYLOAD_VERSION,
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  configLineOptionsChangeIssues,
  type ConfigLineOptions,
  type ConfigRevisionPayload,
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
  line: { slug: string; id: string | null; status: string | null };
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

  // Bootstrap plans: the platform line owner is created with the default vendor plan (ensurePlatformLineOwner).
  for (const audience of ['END_USER', 'VENDOR'] as const) {
    const defaults = await prisma.planDefinition.count({ where: { audience, isDefault: true } });
    if (defaults !== 1) problems.push(`plans: ${defaults} default ${audience} plans, expected 1 (run the bootstrap first)`);
  }

  const leaf = await prisma.category.findUnique({ where: { slug: CONFIG_MODULE_CATEGORY_SLUG }, select: { id: true, _count: { select: { children: true } } } });
  if (!leaf) problems.push(`category: the ${CONFIG_MODULE_CATEGORY_SLUG} leaf is missing (migration 20261030120100)`);
  else if (leaf._count.children) problems.push(`category: ${CONFIG_MODULE_CATEGORY_SLUG} is not a leaf`);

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
    else if (c.slug === CONFIG_MODULE_CATEGORY_SLUG) problems.push(`category: "${slug}" is the reserved module leaf`);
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

/** Reads the line and its templates and decides every write; conflicts refuse the whole run before any write. */
export async function planLineSeed(
  prisma: PrismaService,
  data: SeedLineData,
  categoryIds: ReadonlyMap<string, string>,
  database: string,
  activate: boolean,
): Promise<SeedPlan & { payloads: Map<string, ConfigRevisionPayload> }> {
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

  const line = await prisma.configLine.findUnique({
    where: { slug: data.line.slug },
    select: { id: true, name: true, kind: true, status: true, ownerKind: true, options: true, carcassDefaults: true },
  });
  if (!line) {
    writes.push({ op: 'line.create', slug: data.line.slug, status: 'DRAFT' });
    for (const t of data.templates) writes.push({ op: 'template.create', seedKey: t.seedKey, moduleType: t.moduleType, size: sizeOf(t) });
    if (activate) writes.push({ op: 'line.activate', from: 'DRAFT' });
    else notes.push('line: stays DRAFT (pass --activate to publish it)');
    return { database, dataVersion: data.version, line: { slug: data.line.slug, id: null, status: null }, writes, notes, payloads };
  }

  if (line.ownerKind !== 'PLATFORM') conflicts.push(`line ${data.line.slug}: owned by a vendor, not the platform`);
  if (line.kind !== data.line.kind) conflicts.push(`line ${data.line.slug}: kind ${line.kind}, the data says ${data.line.kind}`);
  if (line.name !== data.line.name.trim()) notes.push(`line: name "${line.name}" differs from the data; kept`);

  const storedOptions = ConfigLineOptionsSchema.safeParse(line.options);
  if (!storedOptions.success) conflicts.push('line: the stored option catalogue does not parse');
  else {
    const merged = mergeLineOptions(storedOptions.data, data.line.options);
    conflicts.push(...merged.conflicts);
    notes.push(...merged.notes);
    if (merged.added.length || merged.hidden.length) writes.push({ op: 'line.options', added: merged.added, hidden: merged.hidden });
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
    if (row.currentRevision.payloadVersion !== CONFIG_PAYLOAD_VERSION || stableJson(row.currentRevision.payload) !== stableJson(payloads.get(t.seedKey)))
      changes.push('payload');
    if (row.product.width !== t.width || row.product.height !== t.height || row.product.depth !== t.depth) changes.push('size');
    if (changes.length) writes.push({ op: 'template.revise', seedKey: t.seedKey, productId: row.productId, baseRev: row.currentRev, changes });
  }
  const known = new Set(data.templates.map((t) => t.seedKey));
  for (const r of rows)
    if (!r.seedKey) notes.push(`template ${r.productId}: authored in the admin (no seed key); kept`);
    else if (!known.has(r.seedKey)) notes.push(`template ${r.seedKey}: not in the data; kept (the seed never deletes)`);

  if (activate) {
    if (line.status === 'DRAFT') writes.push({ op: 'line.activate', from: 'DRAFT' });
    else if (line.status === 'HIDDEN') notes.push('line: HIDDEN by an admin; --activate leaves it hidden');
  } else if (line.status === 'DRAFT') notes.push('line: stays DRAFT (pass --activate to publish it)');

  if (conflicts.length) throw new Refusal(`The line data conflicts with the database; nothing was written:\n  - ${conflicts.join('\n  - ')}`);
  return { database, dataVersion: data.version, line: { slug: data.line.slug, id: line.id, status: line.status }, writes, notes, payloads };
}

// ───────────────────────── apply ─────────────────────────

/** Executes the plan through `ConfigLinesService` (audit, feasibility, moderation and the DB triggers all apply). */
async function applyPlan(
  { prisma, lines }: LineSeedDeps,
  data: SeedLineData,
  plan: SeedPlan & { payloads: Map<string, ConfigRevisionPayload> },
  actor: AuthUser,
): Promise<string> {
  let lineId = plan.line.id;
  const contentVersion = async () => (await prisma.configLine.findUniqueOrThrow({ where: { id: lineId! }, select: { contentVersion: true } })).contentVersion;
  const template = (seedKey: string) => data.templates.find((t) => t.seedKey === seedKey)!;
  const lineUpdate: { options?: Record<string, unknown>; carcassDefaults?: Record<string, unknown> } = {};
  for (const w of plan.writes) {
    switch (w.op) {
      case 'line.create':
        lineId = (await lines.createLine({ slug: data.line.slug, name: data.line.name, kind: data.line.kind, options: data.line.options, carcassDefaults: data.line.carcassDefaults }, actor)).id;
        break;
      case 'line.options': {
        const stored = ConfigLineOptionsSchema.parse((await prisma.configLine.findUniqueOrThrow({ where: { id: lineId! }, select: { options: true } })).options);
        lineUpdate.options = mergeLineOptions(stored, data.line.options).next;
        break;
      }
      case 'line.carcass':
        lineUpdate.carcassDefaults = data.line.carcassDefaults;
        break;
      case 'template.create':
        if (Object.keys(lineUpdate).length) await flushLine();
        await lines.createTemplate(lineId!, { name: template(w.seedKey).name, moduleType: template(w.seedKey).moduleType, width: template(w.seedKey).width, height: template(w.seedKey).height, depth: template(w.seedKey).depth, payload: plan.payloads.get(w.seedKey)! as unknown as Record<string, unknown> }, actor, { seedKey: w.seedKey });
        break;
      case 'template.revise': {
        if (Object.keys(lineUpdate).length) await flushLine();
        const t = template(w.seedKey);
        await lines.createRevision(w.productId, { baseRev: w.baseRev, payload: plan.payloads.get(w.seedKey)! as unknown as Record<string, unknown>, width: t.width, height: t.height, depth: t.depth }, actor);
        break;
      }
      case 'line.activate':
        if (Object.keys(lineUpdate).length) await flushLine();
        await lines.updateLine(lineId!, { contentVersion: await contentVersion(), status: 'ACTIVE' }, actor);
        break;
    }
  }
  if (Object.keys(lineUpdate).length) await flushLine();
  return lineId!;

  // Options and carcass go in one PATCH (one content version), before any template is judged against the carcass.
  async function flushLine() {
    await lines.updateLine(lineId!, { contentVersion: await contentVersion(), ...lineUpdate }, actor);
    delete lineUpdate.options;
    delete lineUpdate.carcassDefaults;
  }
}

/** Holds the session-level advisory lock on its own connection; the returned function releases it and closes it. */
async function acquireSeedLock(databaseUrl: string, database: string): Promise<() => Promise<void>> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string }>('SELECT current_database() AS db');
    if (rows[0]?.db !== database) throw new Refusal(`The lock connection reached "${rows[0]?.db}", expected "${database}"; nothing was written`);
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [SEED_LOCK_KEY]);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
  return async () => {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [SEED_LOCK_KEY]);
    } finally {
      await client.end();
    }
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
  const rows = await deps.prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  const database = rows[0]?.db ?? '?';
  if (database !== options.expectDatabase)
    throw new Refusal(`Connected to database "${database}", expected "${options.expectDatabase}"; nothing was written`);
  log(`config-line seed: database=${database} mode=${options.apply ? 'apply' : 'dry-run'} line=${data.line.slug} v${data.version}`);
  const { actor, categoryIds } = await checkPreconditions(deps.prisma, data, options.actorEmail);
  log(`preconditions: ok (plans, ${CONFIG_MODULE_CATEGORY_SLUG}, ${categoryIds.size} appliance categories, actor ${actor.adminRole})`);
  const release = options.apply ? await acquireSeedLock(deps.databaseUrl, database) : null;
  try {
    const plan = await planLineSeed(deps.prisma, data, categoryIds, database, options.activate);
    const { payloads: _payloads, ...printable } = plan;
    // The planned writes as JSON, one per line, then the differences left alone.
    log(`plan: line ${plan.line.slug} ${plan.line.id ? `${plan.line.id} (${plan.line.status})` : '(new)'}, ${plan.writes.length} writes`);
    for (const w of plan.writes) log(`  ${JSON.stringify(w)}`);
    for (const note of plan.notes) log(`  note: ${note}`);
    if (!options.apply || !plan.writes.length) {
      log(options.apply ? 'nothing to do' : `dry run: ${plan.writes.length} writes planned, nothing written (pass --apply)`);
      return { plan: printable, applied: false, lineId: plan.line.id };
    }
    const lineId = await applyPlan(deps, data, plan, actor);
    const count = (op: SeedWrite['op']) => plan.writes.filter((w) => w.op === op).length;
    log(
      `applied: line ${count('line.create') ? 'created' : 'kept'} (${lineId}), ${count('template.create')} templates created, ` +
        `${count('template.revise')} revised, options ${count('line.options') ? 'updated' : 'unchanged'}, ` +
        `carcass ${count('line.carcass') ? 'updated' : 'unchanged'}, ${count('line.activate') ? 'activated' : 'status unchanged'}`,
    );
    return { plan: printable, applied: true, lineId };
  } finally {
    await release?.();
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
