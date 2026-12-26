import { PrismaPg } from '@prisma/adapter-pg';

/**
 * The one way the API and its CLIs connect to Postgres (R-082): the session runs in UTC, whatever the server, database or
 * role default is. The schema relies on it: `timestamp` columns hold UTC and raw SQL compares them with `now()`, column
 * defaults fill them with CURRENT_TIMESTAMP, and the adapter sends and reads `timestamptz` values as UTC.
 *
 * `options` is a startup parameter. An `options` query parameter in the URL replaces it (the two-zone tests do that).
 */
export const createPgAdapter = (connectionString: string) => new PrismaPg({ connectionString, options: '-c TimeZone=UTC' });
