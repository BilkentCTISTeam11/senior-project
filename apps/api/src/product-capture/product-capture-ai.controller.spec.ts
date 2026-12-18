import type Anthropic from '@anthropic-ai/sdk';
import { APIConnectionError, APIConnectionTimeoutError, InternalServerError } from '@anthropic-ai/sdk';
import { Global, type INestApplication, Logger, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SkeletonRunner } from '@keyif/photo-model';
import { aiCostMicroUsd } from '../ai/ai-pricing';
import { AuthEventsService } from '../auth/events/auth-events.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { realConsentCheck, type FixtureConsentRow } from '../capture-evidence/__fixtures__/consent-check';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { TenantGuard, VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import { CAPTURE_AI_TIMEOUT_MS, CAPTURE_AI_TRANSPORT, CaptureAiCallError, CaptureAiClient, type CaptureAiTransport } from './product-capture-ai.client';
import { VendorProductCaptureAiController } from './product-capture-ai.controller';
import { CaptureAiLedger, LEDGER_LOCK_FILE, OC12_EXPERIMENT_CAP_USD, OC12_TOTAL_CAP_USD, type Ledger } from './product-capture-ai.ledger';
import { ProductCaptureAiModule } from './product-capture-ai.module';
import { captureAiBoundUsd } from './product-capture-ai.service';
import { ProductCaptureModule } from './product-capture.module';
import { SKELETON_RUNNER } from './product-capture.service';

const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
// §22.5: `modelAnswers` are what the model says (view, frontEdge), each with the route answer worked out from it; `answers`
// are route-shape answers the phone reads (their keys are the keys the route must send).
type ModelAnswer = { answer: Record<string, unknown> & { faces?: Record<string, unknown>[] }; route: Record<string, unknown> & { faces?: Record<string, unknown>[] } };
type Fixture = { requests: unknown[]; answers: Record<string, unknown>[]; modelAnswers: ModelAnswer[] };
const recogniseFixture = JSON.parse(readFileSync(join(FIXTURES, 'capture-ai-recognise.json'), 'utf8')) as Fixture;
const guideFixture = JSON.parse(readFileSync(join(FIXTURES, 'capture-ai-guide.json'), 'utf8')) as Fixture;
const keysOf = (value: object) => Object.keys(value).sort();
const SECRET = 'test-access-secret-at-least-32-characters-long';
const ROUTE = '/vendor/product-captures/ai';
const TESTER = '7a1e5c3a-2b4f-4e6a-8c9d-0a1b2c3d4e5f';
const OTHER = '0b9c8d7e-6f5a-4b3c-9d2e-1f0a9b8c7d6e';
const USAGE = { input_tokens: 1412, output_tokens: 87, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

const jpeg = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 120, g: 110, b: 100 } } }).jpeg().toBuffer();
const message = (text: string, stop: Anthropic.Message['stop_reason'] = 'end_turn', usage = USAGE): Anthropic.Message => ({
  id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_sequence: null, stop_reason: stop,
  content: [{ type: 'text', text, citations: null }], usage,
} as unknown as Anthropic.Message);
const usdOf = (usage = USAGE) => Number(aiCostMicroUsd('claude-haiku-5-5', {
  inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: usage.cache_read_input_tokens, cacheWriteTokens: usage.cache_creation_input_tokens,
})) / 1_000_000;

describe('OC-12 §20.3: POST vendor/product-captures/ai, through the real JWT, role and tenant guards, with a fake model', () => {
  let app: INestApplication;
  let dir: string;
  let ledgerPath: string;
  const state = { skeleton: true, ai: true, userIds: [TESTER] as string[], member: true };
  let clock = 0;
  const jwt = new JwtService();
  const findUser = vi.fn(async () => ({ deletedAt: null, status: 'ACTIVE', suspendedUntil: null }));
  const findMember = vi.fn(async () => (state.member ? { vendorId: 'v', role: 'MEMBER', vendor: { status: 'APPROVED' } } : null));
  const token = (sub = TESTER, role = 'VENDOR_USER') => jwt.sign({ sub, email: 'v@example.test', role, typ: 'access' }, { secret: SECRET });
  const consents: Record<string, FixtureConsentRow[]> = { [TESTER]: [{ textVersion: 1 }], [OTHER]: [{ textVersion: 1 }], 'c3d2e1f0-a9b8-4c7d-8e6f-5a4b3c2d1e0f': [] };
  const assertConsent = vi.fn(realConsentCheck(consents).assertObjectCaptureConsent);
  // The fake model: `reply` answers each call; it may read the ledger meanwhile (reserve-before).
  let reply: (body: Anthropic.MessageCreateParamsNonStreaming, options: { signal: AbortSignal; timeout: number }) => Promise<Anthropic.Message>;
  const transport = { configured: true, create: vi.fn((body: Anthropic.MessageCreateParamsNonStreaming, options: { signal: AbortSignal; timeout: number }) => reply(body, options)) };
  const runner: SkeletonRunner = { running: false, run: vi.fn(async () => { throw new Error('no skeleton run in this spec'); }) };
  let still: Buffer;

  @Global()
  @Module({
    providers: [
      {
        provide: AppConfigService,
        useValue: {
          get productDepthCaptureApiEnabled() { return state.skeleton; },
          get productCaptureSubmitTest() { return { enabled: false, userIds: [], dir: undefined }; },
          get productCaptureAiTest() { return { enabled: state.ai, userIds: [...state.userIds], ledger: ledgerPath }; },
          isProduction: false, jwt: { accessSecret: SECRET }, surfaceRule: { mode: 'off' }, mfa: { admin: 'off' }, appAdmin: { areas: [] }, get: (key: string) => key === 'RATE_LIMIT_ENABLED',
        },
      },
      { provide: PrismaService, useValue: { user: { findUnique: findUser }, vendorMember: { findUnique: findMember } } },
      { provide: JwtService, useValue: jwt },
      { provide: AuthEventsService, useValue: { enabled: false } },
      { provide: PerUserRateCounter, useValue: new PerUserRateCounter(() => clock) },
      { provide: CaptureEvidenceService, useValue: { assertObjectCaptureConsent: assertConsent } },
    ],
    exports: [AppConfigService, PrismaService, JwtService, AuthEventsService, PerUserRateCounter, CaptureEvidenceService],
  })
  class TestInfra {}

  beforeAll(async () => {
    // Inside this package (removed after the run); never /tmp.
    dir = mkdtempSync(join(__dirname, '.tmp-ai-ledger-'));
    ledgerPath = join(dir, 'ledger.json');
    still = await jpeg(768, 640);
    const moduleRef = await Test.createTestingModule({
      imports: [TestInfra, ProductCaptureModule, ProductCaptureAiModule],
      providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }, { provide: APP_GUARD, useClass: RolesGuard }, { provide: APP_GUARD, useClass: TenantGuard }],
    }).overrideProvider(SKELETON_RUNNER).useValue(runner).overrideProvider(CAPTURE_AI_TRANSPORT).useValue(transport).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => {
    Object.assign(state, { skeleton: true, ai: true, userIds: [TESTER], member: true });
    transport.configured = true;
    reply = async () => message(JSON.stringify(ONE_STILL));
    clock += 61_000;
    for (const fn of [findUser, findMember, assertConsent, transport.create]) fn.mockClear();
    rmSync(ledgerPath, { force: true });
    rmSync(join(dir, LEDGER_LOCK_FILE), { force: true });
  });
  afterEach(() => vi.restoreAllMocks());

  const post = (body: unknown, images: Buffer[] = [still], auth: string | null = token(), field = 'images') => {
    let r = request(app.getHttpServer()).post(ROUTE);
    if (auth) r = r.set('Authorization', `Bearer ${auth}`);
    if (body !== undefined) r = r.field('request', typeof body === 'string' ? body : JSON.stringify(body));
    images.forEach((bytes, i) => { r = r.attach(field, bytes, { filename: `still-${i}.jpg`, contentType: 'image/jpeg' }); });
    return r;
  };
  const RECOGNISE = recogniseFixture.requests[0];
  // §21.2: one face per still sent; most calls here send one still (the fixture's first answer has two faces). §22.5: the
  // fake model answers in the model's shape; the route answers in the phone's.
  const FIRST = recogniseFixture.modelAnswers[0]!;
  const ONE_STILL = { ...FIRST.answer, faces: [FIRST.answer.faces![0]!] };
  const GUIDE = guideFixture.requests[0];
  const ledger = (): Ledger => JSON.parse(readFileSync(ledgerPath, 'utf8')) as Ledger;

  it('is declared for vendor users of an approved vendor, in a module of its own', () => {
    expect(Reflect.getMetadata(ROLES_KEY, VendorProductCaptureAiController)).toEqual(['VENDOR_USER']);
    expect(Reflect.getMetadata(VENDOR_SCOPED_KEY, VendorProductCaptureAiController)).toEqual({ access: 'approved' });
    expect(Reflect.getMetadata('controllers', ProductCaptureAiModule)).toEqual([VendorProductCaptureAiController]);
  });

  it('gate 1: while the skeleton switch is off, 404 NOT_FOUND for every caller before any guard reads the database', async () => {
    state.skeleton = false;
    for (const res of [await post(RECOGNISE, [], null), await post(RECOGNISE, [], token(TESTER, 'END_USER')), await post(RECOGNISE, [])]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
    expect(findUser).not.toHaveBeenCalled();
    expect(transport.create).not.toHaveBeenCalled();
  });

  it('gate 2: the guards run before the AI switch (401 without a token, 403 for a non-vendor)', async () => {
    expect((await post(RECOGNISE, [], null)).body.code).toBe('AUTH_REQUIRED');
    expect((await post(RECOGNISE, [], token(TESTER, 'END_USER'))).body.code).toBe('ROLE_FORBIDDEN');
    expect(assertConsent).not.toHaveBeenCalled();
  });

  it('gate 3: while PRODUCT_CAPTURE_AI_TEST_ENABLED is off, 404 NOT_FOUND; consent is not asked and nothing is spent', async () => {
    state.ai = false;
    const res = await post(RECOGNISE);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(assertConsent).not.toHaveBeenCalled();
    expect(transport.create).not.toHaveBeenCalled();
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it('gate 4: 403 AI_NOT_OPEN for an account off the test list, before the consent check and the body', async () => {
    const res = await post(RECOGNISE, [], token(OTHER));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('AI_NOT_OPEN');
    expect(assertConsent).not.toHaveBeenCalled();
    state.userIds = [];
    expect((await post(RECOGNISE, [], token())).body.code).toBe('AI_NOT_OPEN');
  });

  it('gate 5: 400 OBJECT_CAPTURE_CONSENT_REQUIRED without the consent (a listed account), before the body and the model', async () => {
    const missing = 'c3d2e1f0-a9b8-4c7d-8e6f-5a4b3c2d1e0f';
    state.userIds = [TESTER, missing];
    const res = await post(RECOGNISE, [still], token(missing));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('OBJECT_CAPTURE_CONSENT_REQUIRED');
    expect(assertConsent).toHaveBeenCalledWith(missing, 'SCAN_FRAMES');
    expect(transport.create).not.toHaveBeenCalled();
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it('200 recognise: the parsed answer, its cost and time; the bound is reserved before the call and settled after', async () => {
    let during: Ledger | null = null;
    reply = async () => { during = ledger(); return message(`Here: ${JSON.stringify(FIRST.answer)}`); };
    const second = await jpeg(700, 768);
    const res = await post(RECOGNISE, [still, second]);
    expect(res.status).toBe(200);
    // §22.5: front/toward → front 0; side/left → right +90; the model's view words stay on the server.
    expect(res.body).toEqual({ kind: 'recognise', answer: FIRST.route, usd: usdOf(), ms: expect.any(Number) });
    expect(res.body.answer.faces).toEqual([{ face: 'front', faceYawDeg: 0, faceConfidence: 0.92 }, { face: 'right', faceYawDeg: 90, faceConfidence: 0.71 }]);
    // Reserve-before: while the model ran, the ledger held the call's bound as spent.
    expect(during!.entries).toHaveLength(1);
    expect(during!.entries[0]).toMatchObject({ experiment: 'D4b', usd: captureAiBoundUsd(2) });
    expect(during!.entries[0]!.note).toMatch(/^capture-ai-[0-9a-f]{8} recognise \(bound, unsettled\)$/);
    // Settle-after: the actual cost in its place; no user id, hint or answer in the note.
    const after = ledger();
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0]!.usd).toBe(usdOf());
    expect(after.entries[0]!.note).toMatch(/^capture-ai-[0-9a-f]{8} recognise ok \d+ ms$/);
    expect(JSON.stringify(after)).not.toMatch(new RegExp(`${TESTER}|nebran|Berjer`));
    // The request the model got: §20.3's settings, the stills first, no user id.
    const [body, options] = transport.create.mock.calls[0]!;
    expect(body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 300, thinking: { type: 'disabled' }, output_config: { effort: 'low' } });
    for (const key of ['temperature', 'top_p', 'top_k', 'metadata']) expect(body).not.toHaveProperty(key);
    // §23 P1.8: the system text is one cached block (the five-minute ephemeral cache); no other block carries a breakpoint.
    expect(body.system).toEqual([{ type: 'text', text: expect.stringContaining('Decide the template by these rules first'), cache_control: { type: 'ephemeral' } }]);
    expect(body).not.toHaveProperty('cache_control');
    const content = (body.messages[0]!.content as Anthropic.ContentBlockParam[]);
    expect(content.map((block) => block.type)).toEqual(['image', 'image', 'text']);
    const sent = (content[0] as Anthropic.ImageBlockParam).source as Anthropic.Base64ImageSource;
    expect(sent).toMatchObject({ type: 'base64', media_type: 'image/jpeg' });
    expect(await sharp(Buffer.from(sent.data, 'base64')).metadata()).toMatchObject({ format: 'jpeg', width: 768, height: 640 });
    expect((content[2] as Anthropic.TextBlockParam).text).toContain('nebran deri');
    expect(JSON.stringify(body)).not.toContain(TESTER);
    expect(options.timeout).toBe(CAPTURE_AI_TIMEOUT_MS);
  });

  it('200 guide: one still, the coverage in the text, the guidance answer', async () => {
    reply = async () => message(JSON.stringify(guideFixture.modelAnswers[0]!.answer));
    const res = await post(GUIDE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ kind: 'guide', answer: guideFixture.modelAnswers[0]!.route, usd: usdOf(), ms: expect.any(Number) });
    const text = ((transport.create.mock.calls[0]![0].messages[0]!.content as Anthropic.ContentBlockParam[])[1] as Anthropic.TextBlockParam).text;
    expect(text).toContain('Sides seen so far (worked out from the earlier photos): front.');
    expect(ledger().entries[0]!.usd).toBe(usdOf());
  });

  it('§22.5: the answer the phone gets has exactly today\'s keys (face, faceYawDeg, faceConfidence); no view or frontEdge', async () => {
    // The phone's parser (apps/mobile/src/objectCapture/captureAi.ts) refuses unknown keys; the route-shape fixture
    // answers are what it reads.
    for (const { answer } of guideFixture.modelAnswers) {
      reply = async () => message(JSON.stringify(answer));
      const res = await post(GUIDE);
      expect(res.status).toBe(200);
      expect(keysOf(res.body)).toEqual(['answer', 'kind', 'ms', 'usd']);
      expect(keysOf(res.body.answer)).toEqual(keysOf(guideFixture.answers[0]!));
      expect(JSON.stringify(res.body)).not.toMatch(/"view"|"frontEdge"/);
    }
    for (const { answer } of recogniseFixture.modelAnswers) {
      reply = async () => message(JSON.stringify(answer));
      const images = Array.from({ length: answer.faces!.length }, () => still);
      const res = await post(RECOGNISE, images);
      expect(res.status).toBe(200);
      expect(keysOf(res.body.answer)).toEqual(keysOf(recogniseFixture.answers[0]!));
      for (const face of res.body.answer.faces as object[]) expect(keysOf(face)).toEqual(['face', 'faceConfidence', 'faceYawDeg']);
      expect(JSON.stringify(res.body)).not.toMatch(/"view"|"frontEdge"/);
    }
  });

  it('§22.5: a model answer still in the old shape (face, faceYawDeg) is 502 AI_INVALID_ANSWER; its cost is settled', async () => {
    reply = async () => message(JSON.stringify(guideFixture.answers[0]));
    const guide = await post(GUIDE);
    expect(guide.status).toBe(502);
    expect(guide.body.code).toBe('AI_INVALID_ANSWER');
    reply = async () => message(JSON.stringify({ ...recogniseFixture.answers[1] }));
    const recognise = await post(RECOGNISE);
    expect(recognise.status).toBe(502);
    expect(recognise.body.code).toBe('AI_INVALID_ANSWER');
    expect(ledger().entries.map((entry) => entry.usd)).toEqual([usdOf(), usdOf()]);
  });

  it('sends the stills upright and without metadata (no EXIF place, time or device)', async () => {
    const tagged = await sharp({ create: { width: 640, height: 768, channels: 3, background: '#776655' } })
      .withExif({ IFD0: { Make: 'TestPhone', Copyright: 'owner' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await sharp(tagged).metadata()).exif).toBeDefined();
    expect((await post(RECOGNISE, [tagged])).status).toBe(200);
    const sent = ((transport.create.mock.calls[0]![0].messages[0]!.content as Anthropic.ContentBlockParam[])[0] as Anthropic.ImageBlockParam).source as Anthropic.Base64ImageSource;
    const meta = await sharp(Buffer.from(sent.data, 'base64')).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    // Orientation 6 (turned 90°) is applied: 640 × 768 stored, 768 × 640 upright.
    expect([meta.width, meta.height]).toEqual([768, 640]);
    expect(Buffer.from(sent.data, 'base64').includes(Buffer.from('TestPhone'))).toBe(false);
  });

  it('§21.6: logs the model\'s answer fields (template, parts, confidence, 120 characters of the reason); never a still, a hint or the product name', async () => {
    const lines: string[] = [];
    const logged: unknown[] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => { logged.push(...args); lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); });
    }
    const long = { ...ONE_STILL, reason: `${'Padded arms and a loose cushion, so an armchair. '.repeat(3)}`.slice(0, 190) };
    reply = async () => message(JSON.stringify(long));
    expect((await post(RECOGNISE)).status).toBe(200);
    reply = async () => message(JSON.stringify(guideFixture.modelAnswers[1]!.answer));
    expect((await post(GUIDE)).status).toBe(200);
    reply = async () => message('{"product": 3}');
    await post(RECOGNISE);
    const answers = logged.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && (entry as { event?: unknown }).event === 'capture_ai.answer');
    expect(answers).toHaveLength(3);
    expect(answers[0]).toEqual({
      event: 'capture_ai.answer', kind: 'recognise', outcome: 'ok', ms: expect.any(Number), usd: expect.any(Number),
      template: 'armchair', parts: (long as Record<string, unknown>).parts, confidence: (long as Record<string, unknown>).confidence, reason: long.reason.slice(0, 120), faces: ['front/0/0.92'],
      views: ['front/toward'],
    });
    expect((answers[0]!.reason as string).length).toBe(120);
    // §22.5: the worked-out face and, beside it, the model's own words.
    expect(answers[1]).toMatchObject({ kind: 'guide', outcome: 'ok', blurred: false, partsSeen: ['back'], face: 'back', faceYawDeg: 180, faceConfidence: 0.81, next: 'part:leg',
      view: 'back', frontEdge: 'away' });
    expect(answers[1]).not.toHaveProperty('reason');
    expect(answers[2]).toMatchObject({ kind: 'recognise', outcome: 'invalid_answer', stop: expect.any(String) });
    // §23 P1.8: the refused answer's rule and key names, never its values.
    expect(answers[2]).toMatchObject({ rule: 'keys', keys: ['product'] });
    // The hint ("nebran deri"), the product name ("Berjer"), the guide's own reason text and any image data stay out.
    for (const line of lines) expect(line).not.toMatch(/Berjer|nebran|hidden under the seat|base64|\/9j/);
  });

  it('§21.2: a recognise answer with a face count other than the stills sent is 502 AI_INVALID_ANSWER', async () => {
    reply = async () => message(JSON.stringify(FIRST.answer));
    const res = await post(RECOGNISE);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('AI_INVALID_ANSWER');
  });

  it.each([
    ['an answer outside the contract', () => message(JSON.stringify({ ...ONE_STILL, template: 'sofa' }))],
    ['no JSON at all', () => message('I cannot tell what this is.')],
    ['a refusal', () => message('', 'refusal')],
    ['a cut-off answer', () => message('{"product": "Ber', 'max_tokens')],
  ])('502 AI_INVALID_ANSWER for %s; the actual cost is settled', async (_name, make) => {
    reply = async () => make();
    const res = await post(RECOGNISE);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('AI_INVALID_ANSWER');
    expect(ledger().entries[0]!.usd).toBe(usdOf());
    expect(ledger().entries[0]!.note).toMatch(/recognise invalid answer/);
  });

  it('§23 P1.8: a refused answer logs the rule that failed and its key names; a made-up key and every value stay out', async () => {
    const logged: unknown[] = [];
    vi.spyOn(Logger.prototype, 'log').mockImplementation((...args: unknown[]) => { logged.push(...args); });
    const model = guideFixture.modelAnswers[0]!.answer as Record<string, unknown>;
    reply = async () => message(JSON.stringify({ ...model, next: { side: 'left', part: 'leg', reason: 'Berjer nebran deri' }, 'nebran deri': 'Berjer' }));
    expect((await post(GUIDE)).status).toBe(502);
    reply = async () => message(JSON.stringify({ ...ONE_STILL, template: 'sofa' }));
    expect((await post(RECOGNISE)).status).toBe(502);
    reply = async () => message('{"product": "Ber', 'max_tokens');
    expect((await post(RECOGNISE)).status).toBe(502);
    const answers = logged.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && (entry as { event?: unknown }).event === 'capture_ai.answer');
    expect(answers).toHaveLength(3);
    expect(answers[0]).toMatchObject({ kind: 'guide', outcome: 'invalid_answer', stop: 'end_turn', rule: 'keys', keys: [...Object.keys(model), '?', 'next.side', 'next.part', 'next.reason'] });
    expect(answers[1]).toMatchObject({ kind: 'recognise', outcome: 'invalid_answer', rule: 'template', keys: Object.keys(ONE_STILL) });
    expect(answers[2]).toMatchObject({ kind: 'recognise', outcome: 'invalid_answer', stop: 'max_tokens', rule: 'stop', keys: [] });
    expect(JSON.stringify(logged)).not.toMatch(/Berjer|nebran|sofa/);
  });

  it('§23 P1.8: a next.reason over 120 characters is cut, not refused (200); a bottom view is the bottom face', async () => {
    const model = guideFixture.modelAnswers[0]!.answer as Record<string, unknown>;
    reply = async () => message(JSON.stringify({ ...model, view: 'bottom', frontEdge: 'away', next: { side: 'top', reason: 'x'.repeat(180) } }));
    const res = await post(GUIDE);
    expect(res.status).toBe(200);
    expect(res.body.answer).toMatchObject({ face: 'bottom', faceYawDeg: 0, next: { side: 'top', reason: 'x'.repeat(120) } });
    // The route's answer keeps the shape the phone reads.
    expect(Object.keys(res.body.answer).sort()).toEqual(Object.keys(guideFixture.modelAnswers[0]!.route as object).sort());
  });

  it('§23 P1.8: a cache write and a cache read are priced from the usage (write 1.25×, read 0.1× the input rate)', async () => {
    const cached = { input_tokens: 900, output_tokens: 87, cache_creation_input_tokens: 0, cache_read_input_tokens: 1500 };
    reply = async () => message(JSON.stringify(guideFixture.modelAnswers[0]!.answer), 'end_turn', cached);
    const read = await post(GUIDE);
    expect(read.status).toBe(200);
    // 900 × 0.10 + 87 × 0.50 + 1500 × 0.01 USD/M (the table's thousandths of a micro-USD, the total rounded up).
    expect(read.body.usd).toBe(Math.ceil((900 * 100 + 87 * 500 + 1500 * 10) / 1000) / 1e6);
    expect(read.body.usd).toBe(usdOf(cached));
    const written = { input_tokens: 900, output_tokens: 87, cache_creation_input_tokens: 1500, cache_read_input_tokens: 0 };
    reply = async () => message(JSON.stringify(guideFixture.modelAnswers[0]!.answer), 'end_turn', written);
    const write = await post(GUIDE);
    expect(write.body.usd).toBe(Math.ceil((900 * 100 + 87 * 500 + 1500 * 125) / 1000) / 1e6);
    expect(ledger().entries.map((entry) => entry.usd)).toEqual([usdOf(cached), usdOf(written)]);
  });

  it('504 AI_TIMEOUT when the SDK times out; the bound stays in the ledger', async () => {
    reply = async () => { throw new APIConnectionTimeoutError(); };
    const res = await post(GUIDE);
    expect(res.status).toBe(504);
    expect(res.body.code).toBe('AI_TIMEOUT');
    expect(ledger().entries[0]).toMatchObject({ usd: captureAiBoundUsd(1) });
    expect(ledger().entries[0]!.note).toMatch(/guide ai_timeout, bound kept$/);
  });

  it.each([
    ['a provider error', () => new InternalServerError(500, undefined, 'boom', new Headers())],
    ['a lost connection', () => new APIConnectionError({ message: 'reset' })],
  ])('503 AI_UNAVAILABLE for %s; the bound stays', async (_name, make) => {
    reply = async () => { throw make(); };
    const res = await post(RECOGNISE);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('AI_UNAVAILABLE');
    expect(ledger().entries[0]!.usd).toBe(captureAiBoundUsd(1));
  });

  it('503 AI_UNAVAILABLE without an API key, before anything is reserved', async () => {
    transport.configured = false;
    const res = await post(RECOGNISE);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('AI_UNAVAILABLE');
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it('503 AI_BUDGET when the bound would pass D4b\'s cap or the 12 USD total; nothing is sent and the ledger is unchanged', async () => {
    const at = '2026-11-26T10:00:00.000Z';
    const cases: Ledger[] = [
      { entries: [{ experiment: 'D4b', usd: OC12_EXPERIMENT_CAP_USD.D4b - captureAiBoundUsd(1) / 2, at, note: 'earlier' }] },
      { entries: [{ experiment: 'D2', usd: 6, at, note: 'd2' }, { experiment: 'D5', usd: 2, at, note: 'd5' }, { experiment: 'D2', usd: OC12_TOTAL_CAP_USD - 8 - captureAiBoundUsd(1) / 2, at, note: 'd2 again' }] },
    ];
    for (const before of cases) {
      writeFileSync(ledgerPath, JSON.stringify(before));
      const res = await post(RECOGNISE);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('AI_BUDGET');
      expect(ledger()).toEqual(before);
    }
    expect(transport.create).not.toHaveBeenCalled();
    // Just under both caps it goes through.
    writeFileSync(ledgerPath, JSON.stringify({ entries: [{ experiment: 'D4b', usd: OC12_EXPERIMENT_CAP_USD.D4b - 2 * captureAiBoundUsd(1), at, note: 'earlier' }] }));
    expect((await post(RECOGNISE)).status).toBe(200);
  });

  it('§22.5: a D6 entry (the face measurement) is read, not refused, and counts in the 12 USD total', async () => {
    const at = '2026-11-28T10:00:00.000Z';
    writeFileSync(ledgerPath, JSON.stringify({ entries: [{ experiment: 'D6', usd: 0.002, at, note: 'd6 still 0' }] }));
    expect((await post(RECOGNISE)).status).toBe(200);
    expect(ledger().entries.map((entry) => entry.experiment)).toEqual(['D6', 'D4b']);
    const full: Ledger = { entries: [{ experiment: 'D2', usd: 6, at, note: 'd2' }, { experiment: 'D5', usd: 2, at, note: 'd5' }, { experiment: 'D4b', usd: 3.99, at, note: 'd4b' },
      { experiment: 'D6', usd: OC12_TOTAL_CAP_USD - 11.99 - captureAiBoundUsd(1) / 2, at, note: 'd6' }] };
    writeFileSync(ledgerPath, JSON.stringify(full));
    expect((await post(RECOGNISE)).body.code).toBe('AI_BUDGET');
    expect(ledger()).toEqual(full);
  });

  it('503 AI_BUDGET for an unreadable ledger, and while another run holds its lock (which is left alone)', async () => {
    writeFileSync(ledgerPath, '{"entries": [{"experiment": "X", "usd": 1}]}');
    expect((await post(RECOGNISE)).body.code).toBe('AI_BUDGET');
    rmSync(ledgerPath);
    writeFileSync(join(dir, LEDGER_LOCK_FILE), '');
    const res = await post(RECOGNISE);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('AI_BUDGET');
    expect(existsSync(join(dir, LEDGER_LOCK_FILE))).toBe(true);
    expect(transport.create).not.toHaveBeenCalled();
  });

  it('the ledger it writes is the experiments\' ledger: budget.ts reads it and counts the call under D4b', async () => {
    // budget.ts is outside this package's sources (and the photo-model build), so it is loaded at run time, not compiled here.
    const budget = await import(resolve(__dirname, '../../../../packages/photo-model/experiments/oc12/budget.ts')) as {
      readLedger(path: string): Ledger; spentUsd(ledger: Ledger, experiment?: string): number;
      OC12_TOTAL_CAP_USD: number; OC12_EXPERIMENT_CAP_USD: Record<string, number>;
    };
    expect(budget.OC12_TOTAL_CAP_USD).toBe(OC12_TOTAL_CAP_USD);
    expect(budget.OC12_EXPERIMENT_CAP_USD).toEqual(OC12_EXPERIMENT_CAP_USD);
    // §22.5: the D6 measurement reserves exactly this route's one-still bound per call.
    const d6 = await import(resolve(__dirname, '../../../../packages/photo-model/experiments/oc12/d6-face-eval.ts')) as { D6_BOUND_USD: number };
    expect(d6.D6_BOUND_USD).toBe(captureAiBoundUsd(1));
    await post(RECOGNISE);
    await post(GUIDE);
    const read = budget.readLedger(ledgerPath);
    expect(read.entries).toHaveLength(2);
    expect(budget.spentUsd(read, 'D4b')).toBeCloseTo(2 * usdOf(), 12);
    expect(existsSync(join(dir, LEDGER_LOCK_FILE))).toBe(false);
  });

  it.each([
    ['a still whose long side is over 1024 px', async () => [await jpeg(1100, 800)], 'AI_IMAGE_TOO_LARGE'],
    ['a PNG', async () => [await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } }).png().toBuffer()], 'AI_IMAGE_INVALID'],
    ['bytes that only start like a JPEG', async () => [Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01])], 'AI_IMAGE_INVALID'],
    ['no still', async () => [], 'AI_IMAGE_COUNT'],
    ['three stills', async () => [still, still, still], 'AI_IMAGE_COUNT'],
  ])('400 for %s, before anything is reserved or sent', async (_name, make, code) => {
    const res = await post(RECOGNISE, await make());
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(existsSync(ledgerPath)).toBe(false);
    expect(transport.create).not.toHaveBeenCalled();
  });

  it('400 AI_IMAGE_COUNT for a guide with two stills; 413 PAYLOAD_TOO_LARGE for a still over 1 MB', async () => {
    expect((await post(GUIDE, [still, still])).body.code).toBe('AI_IMAGE_COUNT');
    const big = Buffer.concat([still, Buffer.alloc(1024 * 1024)]);
    const res = await post(RECOGNISE, [big]);
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(transport.create).not.toHaveBeenCalled();
  });

  it.each([
    ['no request field', undefined],
    ['a request that is not JSON', '{'],
    ['an unknown key', { kind: 'recognise', userId: TESTER }],
    ['a guide without its coverage', { kind: 'guide', parts: [] }],
  ])('400 AI_REQUEST_INVALID: %s', async (_name, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('AI_REQUEST_INVALID');
    expect(transport.create).not.toHaveBeenCalled();
  });
});

describe('CaptureAiClient: the hard timer', () => {
  it('aborts a call that does not answer in time (AI_TIMEOUT), whatever the SDK does', async () => {
    let signal: AbortSignal | undefined;
    const hanging: CaptureAiTransport = { configured: true, create: (_body, options) => { signal = options.signal; return new Promise(() => undefined); } };
    const started = Date.now();
    await expect(new CaptureAiClient(hanging).call('system', 'text', [], 50)).rejects.toEqual(new CaptureAiCallError('AI_TIMEOUT'));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(signal?.aborted).toBe(true);
  });
});

describe('CaptureAiLedger', () => {
  it('settles the entry it reserved, among entries other runs added meanwhile', async () => {
    const dir = mkdtempSync(join(__dirname, '.tmp-ai-ledger-'));
    try {
      const path = join(dir, 'ledger.json');
      const ledger = new CaptureAiLedger(path);
      const first = await ledger.reserve(0.001, 'guide');
      writeFileSync(path, JSON.stringify({ entries: [...(await ledger.read()).entries, { experiment: 'D2', usd: 0.5, at: '2026-11-26T10:00:00.000Z', note: 'a D2 call' }] }));
      const second = await ledger.reserve(0.002, 'recognise');
      await ledger.settle(first, 0.0002, 'guide ok');
      await ledger.settle(second, 0.0003, 'recognise ok');
      const entries = (await ledger.read()).entries;
      expect(entries.map((e) => [e.experiment, e.usd])).toEqual([['D4b', 0.0002], ['D2', 0.5], ['D4b', 0.0003]]);
      await expect(ledger.settle('capture-ai-missing', 0, 'x')).rejects.toThrow(/not in the ledger/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
