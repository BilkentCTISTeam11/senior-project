import { STRICT_VALIDATION_OPTIONS } from '../../src/common/validation-options';
import { ValidationPipe, VersioningType, type INestApplication, type InjectionToken } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { config as loadEnv } from 'dotenv';
import { resolve } from 'node:path';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureBodyParsers } from '../../src/body-parsers';
import { configureCors } from '../../src/common/cors';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter';
import { AppConfigService } from '../../src/config/app-config.service';
import { NoopMailer } from '../../src/mail/adapters';
import { MailerPort } from '../../src/mail/mailer.port';
import { PrismaService } from '../../src/prisma/prisma.service';
import { planDefinitions } from '../../src/bootstrap/plans';
import { EntitlementsService } from '../../src/entitlements/entitlements.service';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './e2e-admin';
import { e2eGuardProblems } from './e2e-guard';

loadEnv({ path: [resolve(__dirname, '../../.env'), resolve(__dirname, '../../../../.env')], quiet: true });
process.env.NODE_ENV = 'test';
process.env.MAIL_PROVIDER = 'noop';
process.env.LOG_LEVEL = 'error';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  /** Captured outgoing mail (MAIL_PROVIDER=noop under test). */
  mail: NoopMailer;
  http: () => ReturnType<typeof request>;
  close: () => Promise<void>;
}

/**
 * Boots AppModule against DATABASE_URL; use the isolated e2e DB/Redis from docs/ops/mobile.md.
 * `cors: true` adds main.ts's CORS middleware (subdomains P3b), so preflights and `Access-Control-*` headers are tested for real.
 * Off by default: the other suites keep the app they were written against.
 */
export async function createTestApp(
  overrides: { token: InjectionToken; useValue: unknown }[] = [],
  options: { cors?: boolean } = {},
): Promise<TestApp> {
  const problems = e2eGuardProblems(process.env, 'global');
  if (problems.length) throw new Error(`e2e refused (run: node test/run-e2e-m9.cjs <files>): ${problems.join('; ')}`);
  const builder = Test.createTestingModule({ imports: [AppModule] });
  for (const override of overrides) builder.overrideProvider(override.token).useValue(override.useValue);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false, bodyParser: false });
  app.use(cookieParser());
  const config = app.get(AppConfigService);
  configureBodyParsers(app, config.get('COMMERCE_ENABLED') === 'on');
  if (options.cors) configureCors(app, config);
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe(STRICT_VALIDATION_OPTIONS),
  );
  // Listen once (on a free local port). Without it supertest opens and closes an ephemeral listener for every request,
  // and concurrent requests (Promise.all, race tests) can then hit a closing socket: "read ECONNRESET" on Windows.
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer();
  const prisma = app.get(PrismaService);
  const mail = app.get(MailerPort) as NoopMailer;
  return {
    app,
    prisma,
    mail,
    http: () => request(server),
    close: () => app.close(),
  };
}

export const unique = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export async function registerUser(t: TestApp, overrides: Partial<{ name: string; email: string; password: string }> = {}) {
  const body = {
    name: 'Test User',
    email: `${unique('user')}@test.local`,
    password: 'password123',
    privacyConsent: true,
    ...overrides,
  };
  const res = await t.http().post('/api/v1/auth/register').send(body).expect(201);
  return { ...body, accessToken: res.body.accessToken as string, refreshToken: res.body.refreshToken as string };
}

/**
 * Registers a vendor through the public sign-up. Since P7 (D3) a sign-up lands on the zero-listing application plan;
 * the suites that publish listings model a vendor that has a plan, so by default the helper moves it to the platform
 * plan (`vendor_free`) in the database, as an operator would. `{ plan: 'application' }` keeps the sign-up as is.
 */
export async function registerVendor(
  t: TestApp,
  companyName = `Test Vendor ${unique('')}`,
  options: { plan?: 'application' | 'platform' } = {},
) {
  const body = {
    name: 'Vendor Contact',
    email: `${unique('vendor')}@test.local`,
    password: 'password123',
    companyName,
    taxId: '1234567890',
    privacyConsent: true,
    location: {
      name: 'Merkez',
      address: 'Moda Cad. 1',
      city: 'İstanbul',
      district: 'Kadıköy',
      latitude: 40.98,
      longitude: 29.03,
    },
  };
  const res = await t.http().post('/api/v1/auth/register-vendor').send(body).expect(201);
  if ((options.plan ?? 'platform') === 'platform') {
    const plan = await t.prisma.planDefinition.findUniqueOrThrow({ where: { code: 'vendor_free' }, select: { id: true } });
    await t.prisma.vendorProfile.updateMany({ where: { user: { email: body.email } }, data: { planId: plan.id } });
  }
  return { ...body, accessToken: res.body.accessToken as string, refreshToken: res.body.refreshToken as string };
}

export async function loginAs(t: TestApp, email: string, password: string): Promise<string> {
  const res = await t.http().post('/api/v1/auth/login').send({ email, password }).expect(200);
  return res.body.accessToken as string;
}

/** The dedicated e2e super admin (created by global-setup.ts), never the seed admin. */
export async function adminToken(t: TestApp): Promise<string> {
  return loginAs(t, E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
}

export const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

/**
 * S6 §4.9: paid plans are admin-assigned while payments are off (`POST /users/me/plan` takes the free plan only), so a suite
 * that needs a paid plan assigns it through the same service the admin route uses (`EntitlementsService.switchUserPlan`).
 */
export async function assignPlan(t: TestApp, accessToken: string, planCode: string): Promise<void> {
  const me = await t.http().get('/api/v1/users/me').set(bearer(accessToken)).expect(200);
  await t.app.get(EntitlementsService).switchUserPlan(me.body.id as string, planCode);
}

type PinnablePlanLimits = Partial<
  Record<'roomQuota' | 'designQuota' | 'placementQuota' | 'placementTotalQuota', number | null> & { buildingQuota: number }
>;

/** The END_USER plan limit columns a suite may pin; global-setup.ts re-syncs them to the catalogue at every run start. */
export const PINNABLE_PLAN_LIMITS = [
  'roomQuota',
  'designQuota',
  'placementQuota',
  'placementTotalQuota',
  'buildingQuota',
] as const;

/** The catalogue values (billing/catalogue.ts via planDefinitions()) of the pinnable limits of one plan code. */
export function catalogueLimits(code: string): PinnablePlanLimits {
  const plan = planDefinitions().find((p) => p.code === code);
  if (!plan) throw new Error(`${code} is not a catalogue plan`);
  return Object.fromEntries(PINNABLE_PLAN_LIMITS.map((k) => [k, plan[k] ?? null])) as PinnablePlanLimits;
}

/**
 * S6: plan limits come from the catalogue (the PLAN_FREE_* env overrides are gone). A suite written against other limits
 * pins them on the plan row; the returned function restores the catalogue values (not what the row held at pin time, so
 * a pin left behind by a killed run is not carried forward). e2e files run one at a time.
 */
export async function pinPlanLimits(
  t: TestApp,
  code: string,
  limits: PinnablePlanLimits,
): Promise<() => Promise<void>> {
  const catalogue = catalogueLimits(code);
  const restore = Object.fromEntries(
    Object.keys(limits).map((k) => [k, catalogue[k as keyof PinnablePlanLimits]]),
  ) as PinnablePlanLimits;
  await t.prisma.planDefinition.update({ where: { code }, data: limits });
  return async () => {
    await t.prisma.planDefinition.update({ where: { code }, data: restore });
  };
}
