import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { EntitlementsService } from '../../entitlements/entitlements.service';
import { AiHttpException } from '../ai-http';
import { AiLeaseService } from '../ai-lease.service';
import { AiUserLimitsService, centsToMicroUsd } from '../ai-user-limits.service';
import { AiClient } from '../ai.client';
import { AiError } from '../ai.errors';
import type { AiInputMessage } from '../ai.types';
import { displayText } from '../candidate-query.service';
import type { RoomDraftDto } from './room-draft.dto';
import { DRAFT_TEXT_MAX, DRAFT_TEXT_MIN } from './room-draft.dto';
import { ROOM_DRAFT_PREFIX, draftMessages, errorReport } from './room-draft.prompt';
import { normalizeRoomPlan, type Notice, type PlanError, type RoomDraft } from './room-plan.normalize';
import { RoomPlanParseSchema, roomPlanProvider, type RoomPlan } from './room-plan.schema';
import type { RoomDocument } from '@keyif/scene-schema';

/** Worst-case reserve of one draft (two calls) against the per-user monthly sub-cap, micro-USD. */
export const DRAFT_COST_CAP_MICRO_USD = 10_000;
export const DRAFT_MAX_TOKENS = 4096;

export interface RoomDraftResponse {
  operationId: string;
  draft: RoomDraft;
  document: RoomDocument;
  summary: string;
  assumptions: Notice[];
  warnings: Notice[];
  notes: string[];
}

/** `422 ROOM_DRAFT_INVALID`: the plan stayed unusable after the one retry. `details` are codes and numbers, never text. */
export class RoomDraftInvalidException extends AiHttpException {
  constructor(errors: readonly PlanError[]) {
    super(
      422, 'ROOM_DRAFT_INVALID', 'A valid room could not be made from this description. Try describing the sizes and walls more clearly.',
      errors.map((e) => ({ code: e.code, ...(e.params ? { params: e.params } : {}) })),
    );
  }
}

/**
 * `POST /rooms/ai/draft`: orchestration around the Haiku stage. Effects in this order, nothing before the first provider call
 * costs money: lease -> room quota -> plan gating -> daily draft cap -> per-user monthly sub-cap -> attempt 1 -> (one retry
 * only for the normaliser's error list). Nothing is saved and no allowance is touched; the ledger (`ai_calls`) is the only write.
 */
@Injectable()
export class RoomDraftService {
  private readonly logger = new Logger(RoomDraftService.name);

  constructor(
    private readonly ai: AiClient,
    private readonly leases: AiLeaseService,
    private readonly entitlements: EntitlementsService,
    private readonly limits: AiUserLimitsService,
    private readonly config: AppConfigService,
  ) {}

  async draft(userId: string, dto: RoomDraftDto, signal?: AbortSignal): Promise<RoomDraftResponse> {
    const text = displayText(dto.text, DRAFT_TEXT_MAX);
    if (Array.from(text).length < DRAFT_TEXT_MIN) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The description is empty.', details: { field: 'text' } });
    }
    const locale = dto.locale ?? 'tr';
    const units = dto.units;
    if (signal?.aborted) throw new AiError('AI_ABORTED');

    const lease = await this.leases.acquire(`user:${userId}`);
    try {
      await this.entitlements.assertUser(userId, 'room.create');
      await this.entitlements.assertUser(userId, 'ai.room.draft');
      // AI-12 F5: the monthly cost cap is the plan's, read here under the lease; the draft daily cap stays AI_DRAFT_DAILY_LIMIT.
      const fresh = await this.entitlements.forUser(userId);
      await this.limits.assertDailyOperations(userId, ['room'], this.config.ai.draftDailyLimit, 'AI_DRAFT_LIMIT');
      await this.limits.assertUserMonthlyBudget(userId, DRAFT_COST_CAP_MICRO_USD, centsToMicroUsd(fresh.aiMonthlyCostCapCents));
      if (signal?.aborted) throw new AiError('AI_ABORTED');

      const operationId = randomUUID();
      const first = draftMessages({ text, locale, ...(units ? { units } : {}) });
      const call = async (messages: readonly AiInputMessage[]): Promise<RoomPlan> => (await this.ai.generate({
        feature: 'room', userId, operationId, lease, systemPrefix: ROOM_DRAFT_PREFIX,
        schema: roomPlanProvider.schema as Record<string, unknown>, messages, effort: 'low', maxTokens: DRAFT_MAX_TOKENS,
        // Shape only (no length or count bounds): a failure here is AI_INVALID_OUTPUT (never retried). Everything semantic, over-length
        // and over-count included, is the normaliser's, so its errors can be fed back to the one retry.
        parse: (json) => RoomPlanParseSchema.parse(json), ...(signal ? { signal } : {}),
      })).data;

      const plan1 = await call(first);
      const run1 = normalizeRoomPlan(plan1, { locale, ...(units ? { units } : {}) });
      if (run1.ok) return this.respond(operationId, run1, 1);

      const retry: AiInputMessage[] = [
        ...first,
        { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(plan1) }] },
        errorReport(run1.errors.map((e) => e.message)),
      ];
      const plan2 = await call(retry);
      const run2 = normalizeRoomPlan(plan2, { locale, ...(units ? { units } : {}), finalAttempt: true });
      if (run2.ok) return this.respond(operationId, run2, 2);

      this.logger.warn({ code: 'ROOM_DRAFT_INVALID', operationId, errors: run2.errors.map((e) => e.code) });
      throw new RoomDraftInvalidException(run2.errors);
    } finally {
      await lease.release();
    }
  }

  private respond(operationId: string, run: Extract<ReturnType<typeof normalizeRoomPlan>, { ok: true }>, attempts: number): RoomDraftResponse {
    this.logger.log({
      code: 'ROOM_DRAFT_OK', operationId, attempts, kind: run.draft.kind,
      openings: run.draft.body.openings.length, structures: run.draft.body.structures?.length ?? 0,
    });
    return {
      operationId, draft: run.draft, document: run.document, summary: run.summary,
      assumptions: run.assumptions, warnings: run.warnings, notes: run.notes,
    };
  }
}
