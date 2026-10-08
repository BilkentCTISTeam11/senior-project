import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

/**
 * Offset paging for admin queues and lists. Filters, search, counts and paging all run in SQL; a list is
 * never cut at a fixed `take` without telling the client (`total` / `hasMore` drive "Daha fazla göster").
 * Query strings are converted to numbers by the global ValidationPipe (enableImplicitConversion).
 */
export class PageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number;
}

export class PageMetaDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;

  @ApiProperty()
  hasMore!: boolean;
}

export interface Paged<T> extends PageMetaDto {
  items: T[];
}

export const pageArgs = (q: PageQueryDto): { take: number; skip: number } => ({
  take: q.limit ?? DEFAULT_PAGE_SIZE,
  skip: q.offset ?? 0,
});

export function paged<T>(items: T[], total: number, q: PageQueryDto): Paged<T> {
  const { take, skip } = pageArgs(q);
  return { items, total, limit: take, offset: skip, hasMore: skip + items.length < total };
}
