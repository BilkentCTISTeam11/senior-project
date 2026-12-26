import { Prisma } from '../generated/prisma/client';

/**
 * A Date as a raw SQL value for the `timestamp` (no time zone) columns Prisma writes, which hold UTC (R-082).
 *
 * The pg adapter sends a Date as its UTC wall clock without an offset. `::timestamp` keeps those digits; `::timestamptz`
 * would read them in the session time zone, so `${d}::timestamptz AT TIME ZONE 'UTC'` was off by the zone's offset.
 */
export const utc = (d: Date) => Prisma.sql`${d}::timestamp`;
