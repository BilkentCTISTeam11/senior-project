import { BadRequestException, ConflictException, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { ROOM_MATCH_PROPOSAL_STATUSES, type RoomMatchPass, type RoomMatchStatus } from '@keyif/jobs';
import { type Prisma } from '../../generated/prisma/client';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DetectorAccountGate } from '../detector-account-gate';
import { type MatchApplyDto, type MatchApplyResponse, type MatchDecisionsDto } from './room-match.dto';
import { type RoomMatchResponse } from './room-match.response';
import { isFreshScene, mergeEntries, patchProblem, readClaim, readEntries, readState, type DesignState } from './room-match-decisions';

const disabled = () => new NotFoundException({ code: 'MATCH_DISABLED', message: 'Scan matching is not enabled for this account.' });
const notFound = (what: string) => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });

interface RunRow { id: string; status: string; doc_hash: string; proposal: unknown }
interface StateRow { applied: unknown; entries: unknown }

/** M9-4 §3.3 and P1c: the owner's read of the latest matcher run of a room, the apply claim and the review state. Nothing here writes a design or a room. */
@Injectable()
export class RoomMatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly gate: DetectorAccountGate,
  ) {}

  /** 404 MATCH_DISABLED while the flag is off or the account has no ROOM_DETECTOR feature (the web reads the `match` capability from the GET). */
  private async assertEnabled(userId: string): Promise<void> {
    if (!this.config.get('ROOM_MATCH_ENABLED') || !(await this.gate.isFlagged(userId))) throw disabled();
  }

  /**
   * 404 MATCH_DISABLED while the flag is off or the account has no ROOM_DETECTOR feature. 404 NOT_FOUND for a room that is not the caller's.
   * `run: null` when the room has no live run yet.
   */
  async latest(userId: string, roomId: string): Promise<RoomMatchResponse> {
    await this.assertEnabled(userId);
    const room = await this.prisma.room.findFirst({ where: { id: roomId, userId, deletedAt: null }, select: { id: true } });
    if (!room) throw notFound('Room');
    const runs = await this.prisma.roomMatchRun.findMany({
      where: { roomId, userId, status: { not: 'SUPERSEDED' } },
      // On a created_at tie (a SIZE and a PHOTO run made in the same millisecond) the PHOTO run wins: 'PHOTO' sorts before 'SIZE' ascending, and `id` alone is random.
      orderBy: [{ createdAt: 'desc' }, { pass: 'asc' }, { id: 'desc' }],
      take: 20,
    });
    // The newest run that holds a proposal for the room as it is now wins (a newer PHOTO run that failed must not hide a usable SIZE
    // proposal); without one, the newest run tells the status (QUEUED, RUNNING, FAILED with its code).
    const doc = (await this.prisma.$queryRaw<{ h: string }[]>`SELECT md5(document::text) AS h FROM rooms WHERE id = ${roomId}`)[0]?.h;
    const proposalStatuses = ROOM_MATCH_PROPOSAL_STATUSES as readonly string[];
    const run = runs.find((r) => proposalStatuses.includes(r.status) && r.docHash === doc) ?? runs[0];
    const designs = await this.designStates(roomId, userId);
    if (!run) return { run: null, stale: false, designs };
    const status = run.status as RoomMatchStatus;
    const hasProposal = proposalStatuses.includes(status);
    return {
      // `stale`: the run was made for an older document than the room has now (the editor must not apply it).
      stale: run.docHash !== doc,
      designs,
      run: {
        id: run.id,
        pass: run.pass as RoomMatchPass,
        status,
        matcherVersion: run.matcherVersion,
        catalogueVersion: run.catalogueVersion,
        counts: (run.counts as Record<string, unknown> | null) ?? null,
        proposal: hasProposal ? (run.proposal as Record<string, unknown> | null) : null,
        decisions: {},
        errorCode: run.errorCode,
        createdAt: run.createdAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
      },
    };
  }

  /** The review state of the caller's live designs of the room (a deleted design cascades its row away; a soft-deleted one is filtered here). */
  private async designStates(roomId: string, userId: string): Promise<RoomMatchResponse['designs']> {
    const rows = await this.prisma.roomMatchDesignState.findMany({ where: { roomId, userId, design: { deletedAt: null } } });
    return Object.fromEntries(rows.map((r) => [r.designId, readState(r) as { applied?: Record<string, unknown>; entries: Record<string, unknown> }]));
  }

  /**
   * The claim of the automatic apply (spec 2.2). The design row is locked, so two editors on one design are serialised and exactly one wins;
   * a retry with the winner's `applyId` is answered 200 again. Nothing here writes the design: the editor saves it with the version it claimed.
   */
  async apply(userId: string, roomId: string, dto: MatchApplyDto): Promise<MatchApplyResponse> {
    await this.assertEnabled(userId);
    return this.prisma.$transaction(async (tx) => {
      const [design] = await tx.$queryRaw<{ version: number; scene: unknown }[]>`
        SELECT version, scene FROM designs WHERE id = ${dto.designId} AND room_id = ${roomId} AND user_id = ${userId} AND deleted_at IS NULL FOR UPDATE`;
      if (!design) throw notFound('Design');
      const [room] = await tx.$queryRaw<{ h: string }[]>`SELECT md5(document::text) AS h FROM rooms WHERE id = ${roomId} AND user_id = ${userId} AND deleted_at IS NULL`;
      if (!room) throw notFound('Room');
      // The design's state row, created and locked here (the design row is already locked, so two claims are serialised either way).
      await tx.$executeRaw`INSERT INTO room_match_design_state (design_id, room_id, user_id) VALUES (${dto.designId}, ${roomId}, ${userId}) ON CONFLICT (design_id) DO NOTHING`;
      const [state] = await tx.$queryRaw<StateRow[]>`SELECT applied, entries FROM room_match_design_state WHERE design_id = ${dto.designId} FOR UPDATE`;
      const claimed = readClaim(state?.applied);
      if (claimed) {
        if (claimed.applyId === dto.applyId) return { claimed: true as const, runId: claimed.runId, applyId: claimed.applyId };
        throw new ConflictException({ code: 'MATCH_APPLY_CLAIMED', message: 'This design already took its scan matches.' });
      }
      const [run] = await tx.$queryRaw<RunRow[]>`
        SELECT id, status, doc_hash, proposal FROM room_match_runs WHERE id = ${dto.runId} AND room_id = ${roomId} AND user_id = ${userId}`;
      if (!run) throw notFound('Run');
      if (!(ROOM_MATCH_PROPOSAL_STATUSES as readonly string[]).includes(run.status) || run.doc_hash !== room.h || run.proposal === null)
        throw new ConflictException({ code: 'MATCH_RUN_STALE', message: 'The matches were made for an older scan. Reload to continue.' });
      if (design.version !== dto.designVersion)
        throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'This design was changed elsewhere. Reload to continue.', details: { currentVersion: design.version } });
      if (!isFreshScene(design.scene))
        throw new ConflictException({ code: 'DESIGN_NOT_FRESH', message: 'This design already has products; matches are not applied to it automatically.' });
      const claim = { runId: run.id, applyId: dto.applyId, at: new Date().toISOString(), designVersion: dto.designVersion };
      await tx.roomMatchDesignState.update({ where: { designId: dto.designId }, data: { applied: claim, updatedAt: new Date() } });
      return { claimed: true as const, runId: run.id, applyId: dto.applyId };
    });
  }

  /** Review state of one design (spec 2.3): validated against the run's proposal, merged under a row lock, never touches the claim. */
  async decide(userId: string, roomId: string, dto: MatchDecisionsDto): Promise<DesignState> {
    await this.assertEnabled(userId);
    return this.prisma.$transaction(async (tx) => {
      const [design] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM designs WHERE id = ${dto.designId} AND room_id = ${roomId} AND user_id = ${userId} AND deleted_at IS NULL FOR UPDATE`;
      if (!design) throw notFound('Design');
      const [run] = await tx.$queryRaw<RunRow[]>`
        SELECT id, status, doc_hash, proposal FROM room_match_runs WHERE id = ${dto.runId} AND room_id = ${roomId} AND user_id = ${userId}`;
      if (!run || run.proposal === null || !(ROOM_MATCH_PROPOSAL_STATUSES as readonly string[]).includes(run.status)) throw notFound('Run');
      const problem = patchProblem(run.proposal, dto.entries);
      if (problem) throw new BadRequestException({ code: 'DECISION_INVALID', message: problem });
      await tx.$executeRaw`INSERT INTO room_match_design_state (design_id, room_id, user_id) VALUES (${dto.designId}, ${roomId}, ${userId}) ON CONFLICT (design_id) DO NOTHING`;
      const [state] = await tx.$queryRaw<StateRow[]>`SELECT applied, entries FROM room_match_design_state WHERE design_id = ${dto.designId} FOR UPDATE`;
      const next = mergeEntries(readEntries(state?.entries), dto.entries, new Date().toISOString());
      if (!next) throw new PayloadTooLargeException({ code: 'DECISIONS_TOO_LARGE', message: 'Too many reviewed objects for one design.' });
      const row = await tx.roomMatchDesignState.update({ where: { designId: dto.designId }, data: { entries: next as unknown as Prisma.InputJsonValue, updatedAt: new Date() } });
      return readState(row);
    });
  }
}
