import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { ErrorResponse } from '../../common/error.response';
import { MergeSpaceDto } from './dto/merge.dto';
import { MergeSpaceResponse } from './dto/merge.response';
import { HomeMergeService } from './merge.service';

/** P3-4d: a room scanned inside another one becomes a zone of it (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §5). */
@ApiTags('homes')
@ApiBearerAuth()
@CustomerOnly()
@Controller('homes')
export class HomeMergeController {
  constructor(private readonly merge: HomeMergeService) {}

  @Post(':id/spaces/:spaceId/merge')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Merge a nested room into the larger room as one zone (not undoable)',
    description:
      'P3-4d. The space in the path (B) is removed and becomes the zone `zm_<B space id>` of `intoSpaceId` (A): A’s floor, walls, wall ids, ' +
      'colours, ceiling height and doors stay (the part of B outside A’s floor is cut off); B’s captured objects, structures, interior openings ' +
      'and the wall openings that lie on a wall of A move into A (new opening ids). The server classifies the pair from the stored geometry ' +
      '(nested: at least 85 % of B inside A, B at most 80 % of A, at most 0.5 m² outside: mode CLIP; partial: more than 30 % of B inside A and not nested ' +
      'or a duplicate: mode UNION, A’s floor becomes the union of both floors in one simple ring of at most 40 vertices, A’s walls keep their ids only where ' +
      'both ends are unchanged, wall colours follow their wall, A’s own doors follow a cut wall or are dropped, and a design of A with items blocks); ' +
      'the client’s preview is never trusted. The summary carries `mode`, `newArea`, `edgesChanged`, `openingsReattached`, `openingsDropped`, `coloursLost`. Connections: ' +
      'those between A and B are deleted, those of B are re-pointed to A and become USER rows (duplicates dropped, STAIR rows kept, an opening ' +
      'that did not move is cleared and the row marked stale). A STAIR that starts in B needs A to be a stair room. Designs: an empty design of B ' +
      'goes with it, a design of B with at least one item blocks (409 ROOM_HAS_DESIGN, details roomId, name, count). One transaction: ' +
      'a rejection of the merged document is 422 MERGE_INVALID and nothing is written. dryRun true answers `{ merge }` (no home) after every ' +
      'check, takes no lock and writes nothing. A retry after a lost response (B gone, A carries the zone) answers 200 `{ home, replay: true }` ' +
      'before the baseUpdatedAt check and writes nothing; when the merge made no zone there is no marker and the retry is 404 NOT_FOUND ' +
      '(details.spaceId): reload the home. There is no undo; deleting the zone later does not bring B back.',
  })
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: MergeSpaceResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'VALIDATION_FAILED (body, baseUpdatedAt missing without dryRun, intoSpaceId equal to the path space); OPENING_ABOVE_CEILING: a moved opening is taller than A’s ceiling' })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'NOT_FOUND: home unknown or another user’s; a space that is not a live space of this home (details.spaceId)' })
  @ApiConflictResponse({ type: ErrorResponse, description: 'HOME_CHANGED (stale baseUpdatedAt), ROOM_HAS_DESIGN (a design with items; details roomId, name, count), ROOM_CHANGED (a concurrent room write): nothing is written' })
  @ApiUnprocessableEntityResponse({
    type: ErrorResponse,
    description:
      'MERGE_NOT_NESTED (neither nested nor partial; details.reason NOT_PLACED, DIFFERENT_LEVEL, INVALID_DOCUMENT, INVALID_GEOMETRY, B_LARGER, or kind/share/ratio/outside), MERGE_FLOOR_MISMATCH, ' +
      'MERGE_KIND_MISMATCH, MERGE_HAS_AREAS, MERGE_TOO_LARGE (also: a UNION floor over 40 vertices, details.vertices), MERGE_NOT_ONE_PIECE (UNION: the union has a hole; details.holes), MERGE_INVALID (details.code: the room validator that rejected the merged document), ' +
      'STAIR_ROOM_NOT_ELIGIBLE (details.spaceId: B starts a stair and A is not a stair room)',
  })
  @ApiTooManyRequestsResponse({ type: ErrorResponse, description: 'RATE_LIMITED' })
  mergeSpace(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() dto: MergeSpaceDto,
  ) {
    return this.merge.merge(user.id, id, spaceId, dto);
  }
}
