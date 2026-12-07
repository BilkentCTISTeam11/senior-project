import 'reflect-metadata';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../../config/app-config.service';
import { STRICT_VALIDATION_OPTIONS } from '../../common/validation-options';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { ApproveLayoutAlternativeDto, CreateLayoutAlternativesDto } from './layout-alternatives.dto';
import { LayoutAlternativesController } from './layout-alternatives.controller';
import { LayoutAlternativesFlagGuard } from './layout-alternatives.guard';
import { LayoutAlternativesService } from './layout-alternatives.service';
import { ALTERNATIVES_APPLY_GATE } from './layout-alternatives.gate';

void CurrentUser;
const DESIGN = '00000000-0000-4000-8000-0000000000d1';
const PROPOSAL = '00000000-0000-4000-8000-00000000f001';

async function app(flag: boolean) {
  const service = { create: vi.fn(async () => ({ ok: true })), get: vi.fn(async () => ({ ok: true })), approve: vi.fn(async () => ({ ok: true })), reject: vi.fn(async () => ({ ok: true })), undo: vi.fn(async () => ({ ok: true })) };
  const moduleRef = await Test.createTestingModule({
    controllers: [LayoutAlternativesController],
    providers: [LayoutAlternativesFlagGuard, { provide: LayoutAlternativesService, useValue: service }, { provide: AppConfigService, useValue: { aiDesignAlternativesDev: flag } }],
  }).overrideGuard(AiUserThrottlerGuard).useValue({ canActivate: () => true }).compile();
  const nest: INestApplication = moduleRef.createNestApplication();
  nest.useGlobalPipes(new ValidationPipe(STRICT_VALIDATION_OPTIONS));
  // stands in for the global auth guard: a customer principal on every request
  nest.use((req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: 'u1', role: 'END_USER' }; next(); });
  await nest.init();
  return { nest, service };
}
let current: INestApplication | undefined;
afterEach(async () => { await current?.close(); current = undefined; });

describe('flag AI_DESIGN_ALTERNATIVES_DEV=off', () => {
  it('answers 404 NOT_FOUND on every route before the parameter pipes, the body validation or the service run', async () => {
    const { nest, service } = await app(false);
    current = nest;
    const http = request(nest.getHttpServer());
    const calls = [
      () => http.post(`/designs/${DESIGN}/ai/layout-alternatives`).send({ preset: 'free' }),
      () => http.post('/designs/not-a-uuid/ai/layout-alternatives').send({ nonsense: 1 }),
      () => http.get(`/designs/${DESIGN}/ai/layout-alternatives/${PROPOSAL}`),
      () => http.get(`/designs/${DESIGN}/ai/layout-alternatives/not-a-uuid`),
      () => http.post(`/designs/${DESIGN}/ai/layout-alternatives/${PROPOSAL}/approve`).send({ candidateId: 'c:1' }),
      () => http.post(`/designs/${DESIGN}/ai/layout-alternatives/${PROPOSAL}/reject`).send({}),
      () => http.post(`/designs/${DESIGN}/ai/layout-alternatives/${PROPOSAL}/undo`).send({}),
    ];
    for (const call of calls) {
      const res = await call();
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('with the flag on the routes reach the service, and the strict body pipe still refuses unknown preset and extra keys (400)', async () => {
    const { nest, service } = await app(true);
    current = nest;
    const http = request(nest.getHttpServer());
    expect((await http.post(`/designs/${DESIGN}/ai/layout-alternatives`).send({ preset: 'free' })).status).toBe(200);
    expect((await http.post(`/designs/${DESIGN}/ai/layout-alternatives`).send({ preset: 'free', profile: 'fixture-symmetric' })).status).toBe(200);
    const chat = { chatRequestId: PROPOSAL, confirmedScope: 'whole-room' };
    expect((await http.post(`/designs/${DESIGN}/ai/layout-alternatives`).send(chat)).status).toBe(200);
    expect(service.create).toHaveBeenLastCalledWith('u1', DESIGN, expect.objectContaining(chat));
    for (const body of [{ preset: 'everything' }, { preset: 'free', constraints: { protectedObjectIds: [] } }, { preset: 'free', profile: { balance: 'x' } }, { preset: 'free', poses: [] }, {},
      { chatRequestId: PROPOSAL }, { confirmedScope: 'whole-room' }, { ...chat, chatRequestId: 'not-a-uuid' }, { ...chat, confirmedScope: 'targeted' },
      { ...chat, preset: 'free' }, { ...chat, profile: 'fixture-symmetric' }, { ...chat, room: {} }, { ...chat, protectedItemIds: [] }]) {
      expect((await http.post(`/designs/${DESIGN}/ai/layout-alternatives`).send(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(service.create).toHaveBeenCalledTimes(3);
    expect((await http.post(`/designs/${DESIGN}/ai/layout-alternatives/${PROPOSAL}/approve`).send({ candidateId: 'c:1' })).status).toBe(200);
    for (const body of [{}, { candidateId: 'c:1', scene: {} }, { candidateId: '' }]) {
      expect((await http.post(`/designs/${DESIGN}/ai/layout-alternatives/${PROPOSAL}/approve`).send(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await http.get(`/designs/${DESIGN}/ai/layout-alternatives/not-a-uuid`)).status).toBe(400);
    expect(service.approve).toHaveBeenCalledTimes(1);
  });
});

describe('DTO validation (global strict options)', () => {
  const pipe = new ValidationPipe(STRICT_VALIDATION_OPTIONS);
  it('accepts only an allowlisted preset and profile id', async () => {
    for (const preset of ['free', 'protect-seating', 'scope-living']) expect(await validate(plainToInstance(CreateLayoutAlternativesDto, { preset }))).toEqual([]);
    expect((await validate(plainToInstance(CreateLayoutAlternativesDto, { preset: 'x' }))).map((e) => e.property)).toContain('preset');
    expect((await validate(plainToInstance(CreateLayoutAlternativesDto, { preset: 'free', profile: 'x' }))).map((e) => e.property)).toContain('profile');
    await expect(pipe.transform({ preset: 'free', extra: 1 }, { type: 'body', metatype: CreateLayoutAlternativesDto })).rejects.toMatchObject({ status: 400 });
    await expect(pipe.transform({ candidateId: 'c:1', extra: 1 }, { type: 'body', metatype: ApproveLayoutAlternativeDto })).rejects.toMatchObject({ status: 400 });
  });
});

describe('the apply gate constant', () => {
  it('ships open for the dev-only route after the s4.5 adjudication evaluation (UNSAFE-ACCEPT 0); the route itself stays behind the dev flag', () => { expect(ALTERNATIVES_APPLY_GATE).toBe('open'); });
});
