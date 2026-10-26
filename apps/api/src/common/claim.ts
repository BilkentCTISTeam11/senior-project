import { ConflictException, NotFoundException } from '@nestjs/common';

/**
 * Decisions claim their record with `updateMany({ where: { id, status: <expected> } })`: of two concurrent
 * requests exactly one sees `count === 1`. The loser gets 404 when the record is gone, 409 otherwise.
 */
export function claimLost(
  exists: boolean,
  conflict: { code: string; message: string },
  notFound = 'Not found.',
): NotFoundException | ConflictException {
  return exists
    ? new ConflictException(conflict)
    : new NotFoundException({ code: 'NOT_FOUND', message: notFound });
}
