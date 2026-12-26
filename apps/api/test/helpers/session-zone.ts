import { type AppConfigService } from '../../src/config/app-config.service';
import { PrismaService } from '../../src/prisma/prisma.service';

/** R-082: a suite whose numbers depend on time windows runs once per database session zone. */
export const SESSION_ZONES = ['UTC', 'Europe/Istanbul'] as const;

/**
 * A `createTestApp` override: the app's own connections run in `zone`. The `options` URL parameter replaces the UTC pin of
 * `createPgAdapter`, so the raw SQL under test has to give the same answer without it.
 */
export function sessionZone(zone: (typeof SESSION_ZONES)[number]) {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set('options', `-c TimeZone=${zone}`);
  const config = { get: () => url.toString(), isProduction: false } as unknown as AppConfigService;
  return { token: PrismaService, useValue: new PrismaService(config) };
}
