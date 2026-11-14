import { Injectable, NotFoundException } from '@nestjs/common';
import { ROOM_MATCH_PROPOSAL_STATUSES, type RoomMatchPass, type RoomMatchStatus } from '@keyif/jobs';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DetectorAccountGate } from '../detector-account-gate';
import { type RoomMatchResponse } from './room-match.response';

const disabled = () => new NotFoundException({ code: 'MATCH_DISABLED', message: 'Scan matching is not enabled for this account.' });

/** M9-4 §3.3: the owner's read of the latest matcher run of a room. A proposal only; nothing here writes a design or a room. */
@Injectable()
export class RoomMatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly gate: DetectorAccountGate,
  ) {}

  /**
   * 404 MATCH_DISABLED while the flag is off or the account has no ROOM_DETECTOR feature (the web reads the `match` capability from
   * this call; no run means no UI). 404 NOT_FOUND for a room that is not the caller's. `run: null` when the room has no live run yet.
   */
  async latest(userId: string, roomId: string): Promise<RoomMatchResponse> {
    if (!this.config.get('ROOM_MATCH_ENABLED') || !(await this.gate.isFlagged(userId))) throw disabled();
    const room = await this.prisma.room.findFirst({ where: { id: roomId, userId, deletedAt: null }, select: { id: true } });
    if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const runs = await this.prisma.roomMatchRun.findMany({
      where: { roomId, userId, status: { not: 'SUPERSEDED' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    });
    // The newest run that holds a proposal for the room as it is now wins (a newer PHOTO run that failed must not hide a usable SIZE
    // proposal); without one, the newest run tells the status (QUEUED, RUNNING, FAILED with its code).
    const doc = (await this.prisma.$queryRaw<{ h: string }[]>`SELECT md5(document::text) AS h FROM rooms WHERE id = ${roomId}`)[0]?.h;
    const proposalStatuses = ROOM_MATCH_PROPOSAL_STATUSES as readonly string[];
    const run = runs.find((r) => proposalStatuses.includes(r.status) && r.docHash === doc) ?? runs[0];
    if (!run) return { run: null, stale: false };
    const status = run.status as RoomMatchStatus;
    const hasProposal = (ROOM_MATCH_PROPOSAL_STATUSES as readonly string[]).includes(status);
    return {
      // `stale`: the run was made for an older document than the room has now (the editor must not apply it).
      stale: run.docHash !== doc,
      run: {
        id: run.id,
        pass: run.pass as RoomMatchPass,
        status,
        matcherVersion: run.matcherVersion,
        catalogueVersion: run.catalogueVersion,
        counts: (run.counts as Record<string, unknown> | null) ?? null,
        proposal: hasProposal ? (run.proposal as Record<string, unknown> | null) : null,
        decisions: run.decisions as Record<string, unknown>,
        errorCode: run.errorCode,
        createdAt: run.createdAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
      },
    };
  }
}
