import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { HomeDetailResponse } from '../../dto/home.response';
import type { MergeConnectionsView, MergeSpaceView, MergeSummaryView } from '../merge.service';

export class MergeZoneResponse {
  @ApiProperty({ description: '`zm_<removed space id>`: the marker a retry recognises' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'm², net of the zones inside it' }) area!: number;
}

class MergeMovedResponse {
  @ApiProperty() objects!: number;
  @ApiProperty() structures!: number;
  @ApiProperty() structureOpenings!: number;
  @ApiProperty({ description: 'Wall openings of the removed room put on a wall of A (new ids)' }) openings!: number;
}

class MergeDroppedResponse {
  @ApiProperty({ description: 'Wall openings that lie on no wall of A, do not fit or collide: not moved' }) openings!: number;
  @ApiProperty({ description: 'Structures whose centre is outside A\'s floor' }) structures!: number;
  @ApiProperty() structureOpenings!: number;
}

class MergeBZonesResponse {
  @ApiProperty() kept!: number;
  @ApiProperty() dropped!: number;
}

class MergeCeilingChangeResponse {
  @ApiProperty({ description: 'The removed room\'s ceiling height, m' }) from!: number;
  @ApiProperty({ description: 'A\'s ceiling height, m: the merged room keeps it' }) to!: number;
}

export class MergeConnectionsResponse implements MergeConnectionsView {
  @ApiProperty({ description: 'Deleted: the doors between A and B, duplicates, openings already in use' }) removed!: number;
  @ApiProperty({ description: 'Kept and re-pointed from B to A (marked USER)' }) repointed!: number;
  @ApiProperty({ description: 'Of those, how many lost their opening and are marked stale' }) stale!: number;
}

export class MergeSummaryResponse implements MergeSummaryView {
  @ApiProperty({ format: 'uuid' }) intoSpaceId!: string;
  @ApiProperty({ format: 'uuid' }) removedSpaceId!: string;
  @ApiProperty({ type: MergeZoneResponse, nullable: true, description: 'The zone the removed room became; null when it did not validate (zoneSkipped says why)' }) zone!: MergeZoneResponse | null;
  @ApiPropertyOptional({ enum: ['TOO_SMALL', 'TOO_NARROW', 'NOT_ONE_PIECE', 'ZONE_LIMIT', 'INVALID'] }) zoneSkipped?: 'TOO_SMALL' | 'TOO_NARROW' | 'NOT_ONE_PIECE' | 'ZONE_LIMIT' | 'INVALID';
  @ApiPropertyOptional({ description: 'The validator\'s message when zoneSkipped is INVALID' }) zoneSkippedReason?: string;
  @ApiProperty({ description: 'm²: the part of the removed room outside A\'s floor, cut off' }) clippedArea!: number;
  @ApiProperty({ description: 'm: the removed room\'s floor height minus A\'s; its objects move by it, a stair from or to it changes its rise by the same amount' }) floorDelta!: number;
  @ApiPropertyOptional({ type: MergeCeilingChangeResponse, description: 'Present when the two ceilings differ by more than 0.30 m' }) ceilingChange?: MergeCeilingChangeResponse;
  @ApiProperty() ceilingWarning!: boolean;
  @ApiProperty({ type: MergeMovedResponse }) moved!: MergeMovedResponse;
  @ApiProperty({ type: MergeDroppedResponse }) dropped!: MergeDroppedResponse;
  @ApiProperty({ description: 'Openings of the removed room that are the same opening as one of A\'s (not moved)' }) matchedOpenings!: number;
  @ApiProperty({ description: 'Pairs of captured boxes (one per room) that look like the same object scanned twice; kept, the capture check asks' }) duplicates!: number;
  @ApiProperty({ type: MergeBZonesResponse, description: 'The removed room\'s own zones' }) bZones!: MergeBZonesResponse;
  @ApiProperty({ description: 'A visible captured stair is in the merged room (a stair from the removed room needs a stair room)' }) mergedHasCapturedStair!: boolean;
  @ApiProperty({ enum: ['CLIP', 'UNION'], description: 'CLIP: the removed room lies inside A, A\'s floor is unchanged. UNION: the rooms overlap partly, A\'s floor becomes the union of both' }) mode!: 'CLIP' | 'UNION';
  @ApiProperty({ description: 'm²: A\'s floor area after the merge (CLIP: unchanged)' }) newArea!: number;
  @ApiProperty({ description: 'UNION: A\'s walls that no longer exist as they were (an end moved, cut or swallowed); 0 for CLIP' }) edgesChanged!: number;
  @ApiProperty({ description: 'UNION: A\'s own doors and windows that follow a cut wall onto the new edge that still carries them; 0 for CLIP' }) openingsReattached!: number;
  @ApiProperty({ description: 'UNION: A\'s own doors and windows that lost their wall and are removed; 0 for CLIP' }) openingsDropped!: number;
  @ApiProperty({ description: 'UNION: A\'s wall colours on a changed wall, gone; 0 for CLIP' }) coloursLost!: number;
  @ApiProperty({ type: MergeConnectionsResponse }) connections!: MergeConnectionsResponse;
}

export class MergeSpaceResponse implements MergeSpaceView {
  @ApiPropertyOptional({ type: HomeDetailResponse, description: 'The home after the merge; absent for a dry run' }) home?: HomeDetailResponse;
  @ApiPropertyOptional({ type: MergeSummaryResponse, description: 'What the merge did (dry run: what it would do); absent on a replay (nothing was computed)' }) merge?: MergeSummaryResponse;
  @ApiPropertyOptional({ description: 'true: the merge had already happened (a retry after a lost response); nothing was written, `home` is current' }) replay?: true;
}
