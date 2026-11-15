import { ApiProperty } from '@nestjs/swagger';
import { ROOM_MATCH_PASSES, ROOM_MATCH_STATUSES, type RoomMatchPass, type RoomMatchStatus } from '@keyif/jobs';

export class RoomMatchRunResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ROOM_MATCH_PASSES }) pass!: RoomMatchPass;
  @ApiProperty({ enum: ROOM_MATCH_STATUSES }) status!: RoomMatchStatus;
  @ApiProperty() matcherVersion!: string;
  @ApiProperty({ nullable: true, type: String }) catalogueVersion!: string | null;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true }) counts!: Record<string, unknown> | null;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true, description: 'Only READY and PARTIAL runs carry a proposal (ids, scores and room-local numbers; no photos).' })
  proposal!: Record<string, unknown> | null;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'The P1a column, unused since P1c (the review state is `designs` on the response); always `{}`.' }) decisions!: Record<string, unknown>;
  @ApiProperty({ nullable: true, type: String, description: 'A code (NOT_IMPLEMENTED, ROOM_GONE, RETRIES_EXHAUSTED ...), never free text.' }) errorCode!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) finishedAt!: string | null;
}

export class RoomMatchResponse {
  @ApiProperty({ description: 'True when the run was made for an older document than the room has now: do not apply its proposal.' })
  stale!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true, description: 'M9-4 P1c: the review state of each live design of the room, by design id: `{applied?, entries}` (`applied` = `{runId, applyId, at, designVersion}` once the editor claimed the automatic apply; `entries` = `{[capturedId]: {state, productId?, answer?, at}}`).' })
  designs!: Record<string, { applied?: Record<string, unknown>; entries: Record<string, unknown> }>;

  @ApiProperty({ nullable: true, type: RoomMatchRunResponse, description: 'The newest run with a proposal for the current document, else the newest run that is not SUPERSEDED, or null when the room has none yet.' })
  run!: RoomMatchRunResponse | null;
}
