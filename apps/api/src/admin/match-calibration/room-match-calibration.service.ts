import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { familyOf, MATCHER_VERSION, parseApprovedThresholds, ROOM_MATCH_PROPOSAL_STATUSES, roomMatchCropSetHash } from '@keyif/jobs';
import { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../audit/audit.service';
import { DetectorAccountGate } from '../../capture/detector-account-gate';
import { roomCropPrefix, UUID_LOWER } from '../../capture/object-crops';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { PrivateStorageService } from '../../storage/private-storage.service';
import { consentChain } from '../../users/consent';
import { ConsentStateService } from '../../users/consent-state.service';
import { readState } from '../../capture/room-match/room-match-decisions';
import {
  approxSizeBands, deriveThresholds, exportRow, EXPORT_COLUMNS, isCalibrationReason, isMatchOnlyKey, MIN_N, MIN_PRECISION, populationOf, r1MarginSweep, r1TermTable, rankingStats, REFERENCE_CONSTANTS,
  thresholdDigest, type CalibrationLabel, type LabelRow, type R1Sample, type ThresholdReport,
} from './room-match-calibration';
import { type CropUrlDto, type PutLabelsDto } from './room-match-calibration.dto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGE_SIZE = 20;
export const CROP_URL_TTL_SECONDS = 60;
export const EXPORT_MAX_ROWS = 20_000;
const MAX_ROOMS = 100;
const PROPOSAL_STATUSES = ROOM_MATCH_PROPOSAL_STATUSES as readonly string[];
const R1_HOOD = 'appliances.range_hood';
const R1_AC = 'climate.air_conditioner';

const disabled = () => new NotFoundException({ code: 'CALIBRATION_DISABLED', message: 'Not found.' });
const notFound = (what: string) => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export interface CalibrationCandidate {
  rank: number;
  productId: string;
  name: string | null;
  thumbnailUrl: string | null;
  score: number;
  components: Record<string, number | null>;
  sizeDeltaCm: { w: number; d: number; h: number } | null;
  fits: boolean;
  label: CalibrationLabel | null;
}
export interface CalibrationTask {
  key: string;
  roomId: string;
  roomName: string;
  runId: string;
  capturedId: string;
  groupId: string | null;
  groupSize: number;
  category: string;
  family: string;
  basis: 'photo' | 'size';
  tier: string;
  approximate: boolean;
  matchOnly: boolean;
  reasonTr: string;
  cropCount: number;
  box: { w: number; d: number; h: number } | null;
  review: { state: string; productId: string | null } | null;
  candidates: CalibrationCandidate[];
}

interface Hint { state: string; productId: string | null; answer: string | null; at: string }
interface RoomInfo { id: string; name: string; userId: string; document: unknown }
interface RunInfo { id: string; roomId: string; pass: string; matcherVersion: string; catalogueVersion: string | null; params: unknown; proposal: unknown; cropHash: string; docHash: string }
interface Loaded { room: RoomInfo; run: RunInfo; cropCount: Map<string, number> }

/** Parses a comma-separated uuid list; `valid` is false for an empty list or any malformed entry. */
export function parseIdList(raw: string | undefined): { ids: string[]; valid: boolean } {
  const ids = (raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return { ids, valid: ids.length > 0 && ids.every((i) => UUID.test(i)) };
}

/** `model@revision` of the embedder a run was scored with, from `run.params.embedding`. */
function embedderOf(params: unknown): string | null {
  const e = isRecord(params) && isRecord(params.embedding) ? params.embedding : null;
  return e && typeof e.model === 'string' && typeof e.revision === 'string' ? `${e.model}@${e.revision}` : null;
}

/**
 * M9-4 P1d (docs/tasks/mobile/M9-4-P1d-calibration-spec.md): the owner's calibration page. Every query is scoped to the allowlisted source accounts
 * (the owner's own test accounts, re-checked live), every route is closed unless the flag, the admin allowlist and the user allowlist are all set.
 * Nothing here writes a room, a design or a run; it writes labels and threshold records.
 */
@Injectable()
export class RoomMatchCalibrationService implements OnApplicationBootstrap {
  private readonly log = new Logger(RoomMatchCalibrationService.name);
  private warnedInvalid = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly gate: DetectorAccountGate,
    private readonly consents: ConsentStateService,
    private readonly storage: PrivateStorageService,
    private readonly audit: AuditService,
  ) {}

  private settings(): { enabled: boolean; adminIds: string[]; userIds: string[] } {
    const admins = parseIdList(this.config.get('ROOM_MATCH_CALIBRATION_ADMIN_IDS'));
    const users = parseIdList(this.config.get('ROOM_MATCH_CALIBRATION_USER_IDS'));
    const flag = this.config.get('ROOM_MATCH_CALIBRATION_ENABLED');
    const listed = (this.config.get('ROOM_MATCH_CALIBRATION_ADMIN_IDS') ?? '') !== '' || (this.config.get('ROOM_MATCH_CALIBRATION_USER_IDS') ?? '') !== '';
    if (flag && listed && (!admins.valid || !users.valid) && !this.warnedInvalid) {
      this.warnedInvalid = true;
      this.log.error({ event: 'match_calibration.invalid_allowlist' }); // no values: they are account ids
    }
    return { enabled: flag && admins.valid && users.valid, adminIds: admins.ids, userIds: users.ids };
  }

  /** The guard's check: flag on, both lists valid, and the caller is one of the owner's admin accounts. Anyone else gets the same 404 as "off". */
  assertAccess(adminId: string): void {
    const s = this.settings();
    if (!s.enabled || !s.adminIds.includes(adminId.toLowerCase())) throw disabled();
  }

  /**
   * Audit 2026-11-15 (LOW): an approved live table lists the source accounts it was approved for (`sourceUserIds`), and the worker, which cannot read the allowlist, trusts that
   * list. When the allowlist (ROOM_MATCH_CALIBRATION_USER_IDS) no longer names one of them the approval no longer describes the owner's decision: the table is revoked
   * (SUPERSEDED, like the kill switch) and the owner approves again for the accounts he lists now. Run at start (the allowlist is environment: it changes with a restart) and on
   * every read of the configs. Never throws.
   */
  async revokeStaleApproved(): Promise<number> {
    try {
      const allowed = new Set(this.settings().userIds);
      const rows = await this.prisma.roomMatchThresholdConfig.findMany({ where: { status: 'APPROVED' }, select: { id: true, params: true } });
      let revoked = 0;
      for (const row of rows) {
        const live = parseApprovedThresholds(row.params);
        if (!live || live.sourceUserIds.every((u) => allowed.has(u.toLowerCase()))) continue;
        const done = await this.prisma.roomMatchThresholdConfig.updateMany({ where: { id: row.id, status: 'APPROVED' }, data: { status: 'SUPERSEDED', decidedAt: new Date() } });
        if (done.count) { revoked++; this.log.warn({ event: 'match_calibration.approved_table_revoked', reason: 'allowlist_changed' }); }
      }
      return revoked;
    } catch (error) {
      this.log.warn({ event: 'match_calibration.revoke_stale_failed', err: (error as Error).name });
      return 0;
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.revokeStaleApproved();
  }

  /** The owner's source accounts that are still active customers with ROOM_DETECTOR (live, every call). */
  private async sources(): Promise<string[]> {
    const out: string[] = [];
    for (const id of this.settings().userIds) if (await this.gate.isFlagged(id)) out.push(id);
    return out;
  }

  // ---- reading runs and building tasks -------------------------------------------------------------------------------------------------

  private async loadRuns(sources: string[], basis: 'photo' | 'size', roomId?: string, runId?: string): Promise<Loaded[]> {
    if (!sources.length) return [];
    const rooms: RoomInfo[] = await this.prisma.room.findMany({
      where: { userId: { in: sources }, deletedAt: null, isTemplate: false, ...(roomId ? { id: roomId } : {}) },
      select: { id: true, name: true, userId: true, document: true },
      // Newest first (audit 2026-11-15): with more rooms than MAX_ROOMS the oldest fall off, not the scans the owner just made.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_ROOMS,
    }) as RoomInfo[];
    if (!rooms.length) return [];
    const ids = rooms.map((r) => r.id);
    const hashes = new Map((await this.prisma.$queryRaw<{ id: string; h: string }[]>`SELECT id, md5(document::text) AS h FROM rooms WHERE id = ANY(${ids}::text[])`).map((r) => [r.id, r.h]));
    const runs = await this.prisma.roomMatchRun.findMany({
      where: { roomId: { in: ids }, pass: basis === 'photo' ? 'PHOTO' : 'SIZE', status: { in: [...PROPOSAL_STATUSES] }, proposal: { not: Prisma.AnyNull }, ...(runId ? { id: runId } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      // the (large) proposal is read only for the one run kept per room, below
      select: { id: true, roomId: true, pass: true, matcherVersion: true, catalogueVersion: true, params: true, cropHash: true, docHash: true },
    });
    const crops = await this.prisma.roomObjectCrop.findMany({ where: { roomId: { in: ids }, kind: 'MATCH' }, select: { roomId: true, objectRef: true, storageKey: true, sha256: true, azimuthBin: true, meta: true } });
    const byRoom = new Map<string, typeof crops>();
    for (const c of crops) (byRoom.get(c.roomId) ?? byRoom.set(c.roomId, []).get(c.roomId)!).push(c);
    const chosen: { room: RoomInfo; run: Omit<RunInfo, 'proposal'>; mine: typeof crops }[] = [];
    const out: Loaded[] = [];
    for (const room of rooms) {
      const mine = byRoom.get(room.id) ?? [];
      const fresh = basis === 'size' ? () => true : (r: RunInfo) => mine.length > 0 && r.cropHash === roomMatchCropSetHash(mine);
      // the newest run for the room as it is NOW (document hash) and, for PHOTO, for the crops as they are now: the owner never labels a photo the matcher did not see
      const run = (runs as Omit<RunInfo, 'proposal'>[]).find((r) => r.roomId === room.id && r.docHash === hashes.get(room.id) && fresh({ ...r, proposal: null }));
      if (!run) continue;
      chosen.push({ room, run, mine });
    }
    const proposals = chosen.length ? await this.prisma.roomMatchRun.findMany({ where: { id: { in: chosen.map((c) => c.run.id) } }, select: { id: true, proposal: true } }) : [];
    const proposalOf = new Map(proposals.map((p) => [p.id, p.proposal]));
    for (const c of chosen) {
      const cropCount = new Map<string, number>();
      for (const x of c.mine) cropCount.set(x.objectRef, (cropCount.get(x.objectRef) ?? 0) + 1);
      out.push({ room: c.room, run: { ...c.run, proposal: proposalOf.get(c.run.id) ?? null }, cropCount });
    }
    return out;
  }

  /** Review hints per room: the newest state of each captured object across the room's live designs (a hint only, never a label). */
  private async reviewHints(roomIds: string[]): Promise<Map<string, Map<string, Hint>>> {
    const rows = roomIds.length ? await this.prisma.roomMatchDesignState.findMany({ where: { roomId: { in: roomIds }, design: { deletedAt: null } }, select: { roomId: true, applied: true, entries: true } }) : [];
    const out = new Map<string, Map<string, Hint>>();
    for (const r of rows) {
      const m = out.get(r.roomId) ?? out.set(r.roomId, new Map()).get(r.roomId)!;
      for (const [capturedId, e] of Object.entries(readState(r).entries)) {
        const prev = m.get(capturedId);
        if (!prev || e.at > prev.at) m.set(capturedId, { state: e.state, productId: e.productId ?? null, answer: e.answer ?? null, at: e.at });
      }
    }
    return out;
  }

  private buildTasks(l: Loaded, review: Map<string, Hint> | undefined): CalibrationTask[] {
    const doc = isRecord(l.room.document) ? l.room.document : {};
    const objects = new Map<string, Record<string, unknown>>();
    for (const o of Array.isArray(doc.capturedObjects) ? doc.capturedObjects : []) if (isRecord(o) && typeof o.id === 'string') objects.set(o.id, o);
    const entries = isRecord(l.run.proposal) && Array.isArray(l.run.proposal.entries) ? l.run.proposal.entries : [];
    const sizeOfGroup = new Map<string, number>();
    for (const e of entries) if (isRecord(e) && typeof e.groupId === 'string') sizeOfGroup.set(e.groupId, (sizeOfGroup.get(e.groupId) ?? 0) + 1);
    const seen = new Set<string>();
    const tasks: CalibrationTask[] = [];
    for (const e of entries) {
      if (!isRecord(e) || typeof e.capturedId !== 'string' || e.kind !== 'replace' || (e.tier !== 'CHOOSE' && e.tier !== 'AUTO')) continue;
      if (e.mergedInto !== undefined && e.mergedInto !== null) continue; // a merged curtain run's other boxes: its leader is the task
      if (!isCalibrationReason(e.reasonCode)) continue; // M9-7b B5: a LOW-quality detector box is a guess, not a calibration sample
      const obj = objects.get(e.capturedId);
      const category = obj && typeof obj.category === 'string' ? obj.category : null;
      if (!category) continue; // the object is gone or has no key: the run is stale for it
      const groupId = typeof e.groupId === 'string' ? e.groupId : null;
      if (groupId) { if (seen.has(groupId)) continue; seen.add(groupId); } // the leader = the first entry of the group (entries are sorted by group, then id)
      const cands = (Array.isArray(e.candidates) ? e.candidates : []).slice(0, 3).flatMap((c, i): Omit<CalibrationCandidate, 'name' | 'thumbnailUrl' | 'label'>[] => {
        if (!isRecord(c) || typeof c.productId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(c.productId) || num(c.score) === null) return [];
        const comp = isRecord(c.components) ? c.components : {};
        const d = isRecord(c.sizeDeltaCm) ? c.sizeDeltaCm : null;
        return [{
          rank: i + 1, productId: c.productId, score: c.score as number,
          components: Object.fromEntries(['category', 'appearance', 'colour', 'size', 'material'].map((k) => [k, num(comp[k])])),
          sizeDeltaCm: d && num(d.w) !== null && num(d.d) !== null && num(d.h) !== null ? { w: d.w as number, d: d.d as number, h: d.h as number } : null,
          fits: c.fits === true,
        }];
      });
      if (!cands.length) continue;
      const hint = review?.get(e.capturedId);
      tasks.push({
        key: `${l.run.id}:${e.capturedId}`, roomId: l.room.id, roomName: l.room.name, runId: l.run.id, capturedId: e.capturedId, groupId, groupSize: groupId ? (sizeOfGroup.get(groupId) ?? 1) : 1,
        category, family: familyOf(category), basis: e.basis === 'photo' ? 'photo' : 'size', tier: e.tier, approximate: e.approximate === true, matchOnly: isMatchOnlyKey(category),
        reasonTr: typeof e.reasonTr === 'string' ? e.reasonTr.slice(0, 200) : '', cropCount: l.cropCount.get(e.capturedId) ?? 0,
        box: obj && num(obj.width) !== null && num(obj.depth) !== null && num(obj.height) !== null ? { w: obj.width as number, d: obj.depth as number, h: obj.height as number } : null,
        review: hint ? { state: hint.state, productId: hint.productId } : null,
        candidates: cands.map((c) => ({ ...c, name: null, thumbnailUrl: null, label: null })),
      });
    }
    return tasks;
  }

  private async decorate(tasks: CalibrationTask[], labelRows: { runId: string; capturedId: string; productId: string; label: string }[]): Promise<CalibrationTask[]> {
    const labels = new Map(labelRows.map((r) => [`${r.runId}|${r.capturedId}|${r.productId}`, r.label as CalibrationLabel]));
    const ids = [...new Set(tasks.flatMap((t) => t.candidates.map((c) => c.productId)))];
    const products = ids.length ? await this.prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } } } }) : [];
    const info = new Map(products.map((p) => [p.id, p]));
    return tasks.map((t) => ({
      ...t,
      candidates: t.candidates.map((c) => ({ ...c, name: info.get(c.productId)?.name ?? null, thumbnailUrl: info.get(c.productId)?.images[0]?.url ?? null, label: labels.get(`${t.runId}|${t.capturedId}|${c.productId}`) ?? null })),
    }));
  }

  private taskState(t: CalibrationTask): 'open' | 'done' | 'skipped' {
    const labels = t.candidates.map((c) => c.label);
    if (labels.some((l) => l === null)) return 'open';
    return labels.every((l) => l === 'SKIP') ? 'skipped' : 'done';
  }

  // ---- P1d-a: status, tasks, labels, crop URL, export, threshold report ---------------------------------------------------------------------

  async status(): Promise<Record<string, unknown>> {
    const sources = await this.sources();
    const rooms = sources.length ? await this.prisma.room.count({ where: { userId: { in: sources }, deletedAt: null, isTemplate: false } }) : 0;
    const [approved, proposed] = await Promise.all([this.currentConfig('APPROVED'), this.currentConfig('PROPOSED')]);
    return { matcherVersion: MATCHER_VERSION, sourceAccounts: sources.length, rooms, approved, proposed, minN: MIN_N, minPrecision: MIN_PRECISION };
  }

  async tasks(q: { state?: 'open' | 'done' | 'skipped' | 'all'; basis?: 'photo' | 'size'; family?: string; cursor?: string }) {
    const sources = await this.sources();
    const loaded = await this.loadRuns(sources, q.basis ?? 'photo');
    const hints = await this.reviewHints(loaded.map((l) => l.room.id));
    // a PHOTO run still holds size-basis entries (objects without a crop): they never count, so they belong to the size filter
    const raw = loaded.flatMap((l) => this.buildTasks(l, hints.get(l.room.id))).filter((t) => t.basis === (q.basis ?? 'photo'));
    const labelRows = raw.length ? await this.prisma.roomMatchCalibrationLabel.findMany({ where: { runId: { in: [...new Set(raw.map((t) => t.runId))] } }, select: { runId: true, capturedId: true, productId: true, label: true } }) : [];
    const all = await this.decorate(raw, labelRows);
    const states = all.map((t) => this.taskState(t));
    const progress = { total: all.length, labelled: states.filter((s) => s === 'done').length, skipped: states.filter((s) => s === 'skipped').length, remaining: states.filter((s) => s === 'open').length };
    const wanted = q.state ?? 'open';
    const filtered = all.filter((t, i) => (wanted === 'all' || states[i] === wanted) && (!q.family || t.family === q.family));
    const offset = q.cursor ? Number(q.cursor) : 0;
    const items = filtered.slice(offset, offset + PAGE_SIZE);
    return { items, nextCursor: offset + PAGE_SIZE < filtered.length ? String(offset + PAGE_SIZE) : null, progress };
  }

  /** Writes the labels of one task: the run and room are re-read, every snapshot column is copied from the stored proposal, never from the body. */
  async putLabels(adminId: string, dto: PutLabelsDto): Promise<{ saved: number; cleared: number }> {
    const sources = await this.sources();
    const run = await this.prisma.roomMatchRun.findFirst({ where: { id: dto.runId, userId: { in: sources }, status: { in: [...PROPOSAL_STATUSES] } }, select: { roomId: true, pass: true } });
    if (!run) throw notFound('Run');
    const loaded = (await this.loadRuns(sources, run.pass === 'PHOTO' ? 'photo' : 'size', run.roomId, dto.runId)).find((l) => l.run.id === dto.runId);
    if (!loaded) throw new ConflictException({ code: 'TASK_STALE', message: 'The room or its photos changed since this run; reload the tasks.' });
    if (new Set(dto.labels.map((l) => l.productId)).size !== dto.labels.length) throw new BadRequestException({ code: 'LABEL_INVALID', message: 'a product can be labelled once per request' });
    const task = this.buildTasks(loaded, undefined).find((t) => t.capturedId === dto.capturedId);
    if (!task) throw notFound('Task');
    const rows: Prisma.RoomMatchCalibrationLabelCreateManyInput[] = [];
    const clear: string[] = [];
    for (const l of dto.labels) {
      const cand = task.candidates.find((c) => c.productId === l.productId);
      if (!cand) throw new BadRequestException({ code: 'LABEL_INVALID', message: 'productId is not a candidate of this object' });
      if (l.label === 'CLEAR') { clear.push(l.productId); continue; }
      rows.push({
        roomId: task.roomId, userId: loaded.room.userId, labellerId: adminId, runId: task.runId, matcherVersion: loaded.run.matcherVersion, catalogueVersion: loaded.run.catalogueVersion,
        embedder: embedderOf(loaded.run.params), pass: loaded.run.pass, capturedId: task.capturedId, groupId: task.groupId, category: task.category, family: task.family, productId: cand.productId,
        rank: cand.rank, score: Math.min(1, Math.max(0, cand.score)), basis: task.basis, appearanceScored: cand.components.appearance !== null && cand.components.appearance !== undefined, fits: cand.fits,
        approximate: task.approximate, tier: task.tier, components: cand.components as Prisma.InputJsonValue, sizeDeltaCm: (cand.sizeDeltaCm ?? Prisma.JsonNull) as Prisma.InputJsonValue, label: l.label,
      });
    }
    return this.prisma.$transaction(async (tx) => {
      // the same lock as propose/approve: an approval never reads labels half-way through a write
      await this.lock(tx, loaded.run.matcherVersion);
      let cleared = 0;
      if (clear.length) cleared = (await tx.roomMatchCalibrationLabel.deleteMany({ where: { runId: task.runId, capturedId: task.capturedId, productId: { in: clear } } })).count;
      for (const r of rows) {
        const { roomId: _r, userId: _u, runId, capturedId, productId, ...rest } = r;
        void _r; void _u;
        await tx.roomMatchCalibrationLabel.upsert({ where: { runId_capturedId_productId: { runId, capturedId, productId } }, create: r, update: { ...rest, labelledAt: new Date(), updatedAt: new Date() } });
      }
      return { saved: rows.length, cleared };
    });
  }

  /** A 60 s presigned GET of one MATCH crop of an object in one of the owner's own runs (spec 2). Every check is re-read at signing time. */
  async cropUrl(adminId: string, dto: CropUrlDto) {
    if (!this.storage.enabled) throw new NotFoundException({ code: 'CROPS_UNAVAILABLE', message: 'Not available.' });
    const sources = await this.sources();
    const run = await this.prisma.roomMatchRun.findFirst({ where: { id: dto.runId, userId: { in: sources }, status: { in: [...PROPOSAL_STATUSES] } }, select: { roomId: true, userId: true, pass: true } });
    if (!run) throw notFound('Run');
    // the source account must hold a CURRENT consent for every link of the chain (assertConsent would let a missing one through while enforcement is off)
    for (const link of consentChain('OBJECT_PHOTOS')) if (!(await this.consents.isCurrent(run.userId, link))) throw notFound('Crop');
    const loaded = (await this.loadRuns(sources, run.pass === 'PHOTO' ? 'photo' : 'size', run.roomId, dto.runId)).find((l) => l.run.id === dto.runId);
    if (!loaded) throw new ConflictException({ code: 'TASK_STALE', message: 'The room or its photos changed since this run; reload the tasks.' });
    const entries = isRecord(loaded.run.proposal) && Array.isArray(loaded.run.proposal.entries) ? loaded.run.proposal.entries : [];
    if (!entries.some((e) => isRecord(e) && e.capturedId === dto.capturedId)) throw notFound('Crop');
    const index = dto.index ?? 0;
    const crop = await this.prisma.roomObjectCrop.findUnique({ where: { roomId_objectRef_kind_index: { roomId: run.roomId, objectRef: dto.capturedId, kind: 'MATCH', index } }, select: { storageKey: true } });
    if (!crop || !UUID_LOWER.test(run.userId) || !crop.storageKey.startsWith(roomCropPrefix(run.userId, run.roomId))) throw notFound('Crop');
    const url = await this.storage.presignGet(crop.storageKey, CROP_URL_TTL_SECONDS);
    this.log.log({ event: 'match_calibration.crop_url', admin: adminId, roomId: run.roomId, objectId: dto.capturedId, index }); // never the URL
    return { url, expiresAt: new Date(Date.now() + CROP_URL_TTL_SECONDS * 1000).toISOString(), index, count: loaded.cropCount.get(dto.capturedId) ?? 0 };
  }

  private async labelRows(sources: string[], matcherVersion?: string, db: Pick<Prisma.TransactionClient, 'roomMatchCalibrationLabel'> = this.prisma): Promise<(LabelRow & { pass: string })[]> {
    if (!sources.length) return [];
    // labels of a soft-deleted room are not counted anywhere (the room cascade only fires on a hard delete)
    const rows = await db.roomMatchCalibrationLabel.findMany({ where: { userId: { in: sources }, room: { deletedAt: null }, ...(matcherVersion ? { matcherVersion } : {}) }, orderBy: [{ labelledAt: 'asc' }, { id: 'asc' }], take: EXPORT_MAX_ROWS + 1 });
    if (rows.length > EXPORT_MAX_ROWS) throw new PayloadTooLargeException({ code: 'EXPORT_TOO_LARGE', message: 'Too many labels for one matcher version.' });
    return rows.map((r) => ({
      id: r.id, matcherVersion: r.matcherVersion, catalogueVersion: r.catalogueVersion, embedder: r.embedder, roomId: r.roomId, runId: r.runId, capturedId: r.capturedId, groupId: r.groupId, category: r.category,
      family: r.family, productId: r.productId, rank: r.rank, score: r.score, basis: r.basis, appearanceScored: r.appearanceScored, fits: r.fits, approximate: r.approximate, tier: r.tier,
      label: r.label as CalibrationLabel, labelledAt: r.labelledAt.toISOString(), components: (r.components as Record<string, unknown> | null) ?? null, sizeDeltaCm: (r.sizeDeltaCm as Record<string, unknown> | null) ?? null, pass: r.pass,
    }));
  }

  async thresholds(matcherVersion?: string): Promise<ThresholdReport> {
    const version = matcherVersion ?? MATCHER_VERSION;
    return deriveThresholds(await this.labelRows(await this.sources(), version), version);
  }

  /** The export (spec 6): ids, numbers and enums only. Audit-logged. */
  async export(adminId: string, format: 'csv' | 'json', matcherVersion?: string): Promise<{ filename: string; contentType: string; body: string }> {
    const sources = await this.sources();
    const rows = await this.labelRows(sources, matcherVersion);
    const hints = await this.reviewHints([...new Set(rows.map((r) => r.roomId))]);
    const out = rows.map((r) => {
      const h = hints.get(r.roomId)?.get(r.capturedId);
      const state = h ? (h.state === 'swapped' && h.productId !== r.productId ? 'swapped-other' : h.state) : null;
      return exportRow(r, state ? { state, source: 'design' } : null);
    });
    await this.audit.record({ actorId: adminId, action: 'match-calibration.export', targetType: 'match_calibration', targetId: matcherVersion ?? 'all', metadata: { rows: out.length, format } });
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') return { filename: `match-labels-${stamp}.json`, contentType: 'application/json', body: JSON.stringify({ columns: EXPORT_COLUMNS, rows: out }) };
    const { CSV_BOM, csvLine } = await import('../../common/csv-write');
    return { filename: `match-labels-${stamp}.csv`, contentType: 'text/csv; charset=utf-8', body: CSV_BOM + csvLine([...EXPORT_COLUMNS]) + out.map((r) => csvLine(EXPORT_COLUMNS.map((c) => (typeof r[c] === 'boolean' ? String(r[c]) : (r[c] as string | number | null))))).join('') };
  }

  // ---- P1d-b: configs, propose / approve / reject, tuning -------------------------------------------------------------------------------

  private async currentConfig(status: 'PROPOSED' | 'APPROVED') {
    const row = await this.prisma.roomMatchThresholdConfig.findFirst({ where: { status, matcherVersion: MATCHER_VERSION }, orderBy: { createdAt: 'desc' } });
    return row ? this.configView(row) : null;
  }

  private configView(r: { id: string; status: string; matcherVersion: string; params: unknown; evidence: unknown; digest: string; createdAt: Date; decidedAt: Date | null }) {
    return { id: r.id, status: r.status, matcherVersion: r.matcherVersion, params: r.params, evidence: r.evidence, digest: r.digest, createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null };
  }

  async configs() {
    await this.revokeStaleApproved();
    const rows = await this.prisma.roomMatchThresholdConfig.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 });
    return rows.map((r) => this.configView(r));
  }

  private lock(tx: Prisma.TransactionClient, version: string) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`match-calibration:${version}`}))`;
  }

  private assertCurrentVersion(version: string): void {
    if (version !== MATCHER_VERSION) throw new ConflictException({ code: 'VERSION_MISMATCH', message: 'The matcher version moved on; labels of another version cannot be proposed or approved.' });
  }

  async propose(adminId: string, matcherVersion: string) {
    this.assertCurrentVersion(matcherVersion);
    const sources = await this.sources();
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, matcherVersion);
        const rows = await this.labelRows(sources, matcherVersion, tx);
        const report = deriveThresholds(rows, matcherVersion);
        if (report.scoring.embedders.length > 1) throw new UnprocessableEntityException({ code: 'MIXED_SCORING', message: 'The labels were scored with more than one embedder; label again after the new model.' });
        if (report.scoring.embedders.length === 1 && report.scoring.embedders[0] === 'unknown') throw new UnprocessableEntityException({ code: 'UNKNOWN_EMBEDDER', message: 'The labelled runs do not name their embedder; label again.' });
        if (!Object.keys(report.tAuto).length) throw new UnprocessableEntityException({ code: 'NOTHING_TO_PROPOSE', message: 'No category family has enough confirmed labels yet.' });
        await tx.roomMatchThresholdConfig.updateMany({ where: { matcherVersion, status: 'PROPOSED' }, data: { status: 'SUPERSEDED', decidedAt: new Date() } });
        const row = await tx.roomMatchThresholdConfig.create({
          data: {
            status: 'PROPOSED', matcherVersion, digest: report.digest, createdById: adminId,
            params: { version: 1, tAuto: report.tAuto, minN: report.minN, minPrecision: report.minPrecision, basis: 'photo', embedder: report.scoring.embedders[0] } as Prisma.InputJsonValue,
            evidence: report as unknown as Prisma.InputJsonValue,
          },
        });
        await this.audit.record({ actorId: adminId, action: 'match-calibration.propose', targetType: 'match_threshold_config', targetId: row.id, metadata: { matcherVersion, families: Object.keys(report.tAuto).length, digest: report.digest } }, tx);
        return this.configView(row);
      }, { timeout: 30_000 });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException({ code: 'CONFIG_CONFLICT', message: 'Another proposal was made at the same time; reload.' });
      throw e;
    }
  }

  async approve(adminId: string, id: string, digest: string, confirm: boolean, autoApply = false) {
    if (confirm !== true) throw new BadRequestException({ code: 'CONFIRM_REQUIRED', message: 'confirm must be true.' });
    const sources = await this.sources();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const first = await tx.roomMatchThresholdConfig.findUnique({ where: { id }, select: { matcherVersion: true } });
        if (!first) throw notFound('Config');
        await this.lock(tx, first.matcherVersion);
        const cfg = await tx.roomMatchThresholdConfig.findUnique({ where: { id } });
        if (!cfg) throw notFound('Config');
        if (cfg.status !== 'PROPOSED') throw new ConflictException({ code: 'CONFIG_NOT_PROPOSED', message: 'Only a proposed table can be approved.' });
        this.assertCurrentVersion(cfg.matcherVersion);
        const rows = await this.labelRows(sources, cfg.matcherVersion, tx);
        const fresh = thresholdDigest(cfg.matcherVersion, populationOf(rows, cfg.matcherVersion));
        if (digest !== cfg.digest || fresh !== cfg.digest) throw new ConflictException({ code: 'CONFIG_STALE', message: 'The labels changed since this proposal; propose again.' });
        // A record-only approval must not silently switch a live table off: the owner revokes it first (explicit), then approves.
        if (!autoApply) {
          const current = await tx.roomMatchThresholdConfig.findFirst({ where: { matcherVersion: cfg.matcherVersion, status: 'APPROVED' }, select: { params: true } });
          if (current && parseApprovedThresholds(current.params)) throw new ConflictException({ code: 'LIVE_TABLE_ACTIVE', message: 'A live table is approved; revoke it first.' });
        }
        await tx.roomMatchThresholdConfig.updateMany({ where: { matcherVersion: cfg.matcherVersion, status: 'APPROVED' }, data: { status: 'SUPERSEDED', decidedAt: new Date() } });
        // `autoApply` is the owner's explicit choice in the dialog that says what happens: only then does the matcher read the table, and only for the
        // owner's own source accounts listed here (the worker cannot read users). Without it the row stays a record the matcher never reads.
        let params = cfg.params as Prisma.InputJsonValue;
        if (autoApply) {
          if (!sources.length) throw new UnprocessableEntityException({ code: 'NO_SOURCE_ACCOUNTS', message: 'No active source account is allowlisted.' });
          const live = { ...(cfg.params as Record<string, unknown>), autoApply: true, sourceUserIds: sources };
          if (!parseApprovedThresholds(live)) throw new UnprocessableEntityException({ code: 'CONFIG_INVALID', message: 'The table is not valid for the matcher; propose again.' });
          params = live as Prisma.InputJsonValue;
        }
        const row = await tx.roomMatchThresholdConfig.update({ where: { id }, data: { status: 'APPROVED', approvedById: adminId, decidedAt: new Date(), params } });
        await this.audit.record({ actorId: adminId, action: 'match-calibration.approve', targetType: 'match_threshold_config', targetId: id, metadata: { matcherVersion: cfg.matcherVersion, digest: cfg.digest, autoApply, sourceAccounts: autoApply ? sources.length : 0 } }, tx);
        return this.configView(row);
      }, { timeout: 30_000 });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException({ code: 'CONFIG_CONFLICT', message: 'Another decision was made at the same time; reload.' });
      throw e;
    }
  }

  /**
   * The kill switch: an APPROVED table becomes SUPERSEDED, so no later run reads it. Runs already made keep their AUTO entries (a run's identity does not
   * include the table): they are refreshed by the next room or crop change or a version bump (spec 14, known limit).
   */
  async revoke(adminId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const first = await tx.roomMatchThresholdConfig.findUnique({ where: { id }, select: { matcherVersion: true } });
      if (!first) throw notFound('Config');
      await this.lock(tx, first.matcherVersion);
      const done = await tx.roomMatchThresholdConfig.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'SUPERSEDED', decidedAt: new Date() } });
      if (!done.count) throw new ConflictException({ code: 'CONFIG_NOT_APPROVED', message: 'Only an approved table can be revoked.' });
      await this.audit.record({ actorId: adminId, action: 'match-calibration.revoke', targetType: 'match_threshold_config', targetId: id }, tx);
      return this.configView(await tx.roomMatchThresholdConfig.findUniqueOrThrow({ where: { id } }));
    }, { timeout: 30_000 });
  }

  async reject(adminId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const first = await tx.roomMatchThresholdConfig.findUnique({ where: { id }, select: { matcherVersion: true } });
      if (!first) throw notFound('Config');
      await this.lock(tx, first.matcherVersion);
      const done = await tx.roomMatchThresholdConfig.updateMany({ where: { id, status: 'PROPOSED' }, data: { status: 'REJECTED', decidedAt: new Date() } });
      if (!done.count) throw new ConflictException({ code: 'CONFIG_NOT_PROPOSED', message: 'Only a proposed table can be rejected.' });
      await this.audit.record({ actorId: adminId, action: 'match-calibration.reject', targetType: 'match_threshold_config', targetId: id }, tx);
      return this.configView((await tx.roomMatchThresholdConfig.findUniqueOrThrow({ where: { id } })));
    });
  }

  /** The read-only tuning statistics (spec 9). Nothing here changes any constant. */
  async tuning() {
    const sources = await this.sources();
    const labels = await this.labelRows(sources, MATCHER_VERSION);
    // R1: the questions the owner answered in his designs (the only ground truth), from the newest proposal of each room
    const runs = sources.length
      ? await this.prisma.roomMatchRun.findMany({ where: { userId: { in: sources }, matcherVersion: MATCHER_VERSION, status: { in: [...PROPOSAL_STATUSES] }, proposal: { not: Prisma.AnyNull }, room: { deletedAt: null } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, roomId: true, proposal: true }, take: 200 })
      : [];
    const hints = await this.reviewHints([...new Set(runs.map((r) => r.roomId))]);
    const samples: R1Sample[] = [];
    let decidedWithoutCard = 0;
    const seenRooms = new Set<string>();
    for (const run of runs) {
      if (seenRooms.has(run.roomId)) continue;
      seenRooms.add(run.roomId);
      const entries = isRecord(run.proposal) && Array.isArray(run.proposal.entries) ? run.proposal.entries : [];
      for (const e of entries) {
        if (!isRecord(e) || !isRecord(e.conflict) || e.conflict.rule !== 'R1') continue;
        if (e.conflict.decision === 'decided') { if (Array.isArray(e.conflict.members) && e.conflict.members[0] === e.capturedId) decidedWithoutCard++; continue; } // once per conflict, not per member
        const answer = typeof e.capturedId === 'string' ? hints.get(run.roomId)?.get(e.capturedId) : undefined;
        const score = num(e.conflict.score);
        if (!answer || answer.state !== 'answered' || score === null) continue;
        const a = answer.answer;
        if (a !== R1_HOOD && a !== R1_AC) continue;
        const evidence = (Array.isArray(e.conflict.evidence) ? e.conflict.evidence : []).flatMap((x) => (isRecord(x) && typeof x.term === 'string' && num(x.value) !== null ? [{ term: x.term, value: x.value as number }] : []));
        samples.push({ score, answer: a, evidence });
      }
    }
    return {
      matcherVersion: MATCHER_VERSION, reference: REFERENCE_CONSTANTS,
      r1: { answered: samples.length, decidedWithoutCard, sweep: r1MarginSweep(samples), terms: r1TermTable(samples) },
      approxBands: approxSizeBands(labels, MATCHER_VERSION),
      ranking: rankingStats(labels, MATCHER_VERSION),
    };
  }
}
