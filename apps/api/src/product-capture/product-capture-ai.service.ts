import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  CAPTURE_AI_IMAGES,
  CAPTURE_AI_MODEL,
  captureAiPrompt,
  parseCaptureAiAnswer,
  parseCaptureAiRequest,
  type CaptureAiAnswer,
  type CaptureAiKind,
  type CaptureAiRequest,
} from '@keyif/photo-model';
import sharp from 'sharp';
import { aiCostMicroUsd } from '../ai/ai-pricing';
import { AppConfigService } from '../config/app-config.service';
import { CaptureAiCallError, CaptureAiClient } from './product-capture-ai.client';
import { CaptureAiLedger, LedgerError } from './product-capture-ai.ledger';
import { CAPTURE_DISABLED, type CaptureUpload } from './product-capture.service';

/** §20.3's bound per still: a 768 px still is about 800 tokens; twice that covers a 1024 px one. */
export const CAPTURE_AI_IMAGE_TOKEN_BOUND = 1_600;
/** The system and user text of either call (measured well under it: `capture-ai.test.ts` in @keyif/photo-model). */
export const CAPTURE_AI_TEXT_TOKEN_BOUND = 1_500;
/** The phone resizes to 768 px on the long side; anything over this is refused before any spend. */
export const CAPTURE_AI_MAX_IMAGE_SIDE = 1_024;
export const CAPTURE_AI_MAX_REQUEST_BYTES = 8 * 1024;

export interface CaptureAiResponse {
  kind: CaptureAiKind;
  answer: CaptureAiAnswer;
  /** The call's cost from its usage at the repo's price table (USD). */
  usd: number;
  /** The model call's wall time (ms). */
  ms: number;
}

const usdOf = (microUsd: bigint) => Number(microUsd) / 1_000_000;

/** The reserved upper bound of a call with this many stills (USD): (stills × 1600 + 1500) input tokens and 300 output. */
export function captureAiBoundUsd(images: number): number {
  return usdOf(aiCostMicroUsd(CAPTURE_AI_MODEL, { inputTokens: images * CAPTURE_AI_IMAGE_TOKEN_BOUND + CAPTURE_AI_TEXT_TOKEN_BOUND, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0 }));
}

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

/**
 * OC-12 §20.3, TEST ONLY (CLO NO-GO for real vendors stays: docs/tasks/capture/OC-12-clo-opinion.md): the capture flow's two
 * low-cost calls. Nothing is stored; the stills are sent to the model and dropped. No user id, world map or depth goes to the
 * model; nothing of a still, a hint or an answer is logged (only the kind, the outcome, the time and the cost).
 */
@Injectable()
export class ProductCaptureAiService {
  private readonly log = new Logger(ProductCaptureAiService.name);

  constructor(private readonly config: AppConfigService, private readonly client: CaptureAiClient) {}

  /** 404 while the switch is off; 403 AI_NOT_OPEN off the test list. Before the body is read. */
  assertOpen(userId: string): void {
    const settings = this.config.productCaptureAiTest;
    if (!settings.enabled) throw new NotFoundException(CAPTURE_DISABLED);
    if (!settings.userIds.includes(userId.toLowerCase())) throw new ForbiddenException({ code: 'AI_NOT_OPEN', message: 'The capture AI is open to test accounts only.' });
  }

  /** Every 400 comes before anything is reserved or sent. */
  async run(requestText: unknown, files: readonly CaptureUpload[]): Promise<CaptureAiResponse> {
    const request = this.request(requestText);
    const limits = CAPTURE_AI_IMAGES[request.kind];
    if (files.length < limits.min || files.length > limits.max) {
      throw new BadRequestException({ code: 'AI_IMAGE_COUNT', message: `Send ${limits.min === limits.max ? limits.min : `${limits.min}–${limits.max}`} JPEG still(s) in the "images" field for ${request.kind}.` });
    }
    const stills: Buffer[] = [];
    for (const file of files) stills.push(await this.checkImage(file.buffer));

    const ledgerPath = this.config.productCaptureAiTest.ledger;
    if (!this.client.configured || !ledgerPath) throw new ServiceUnavailableException({ code: 'AI_UNAVAILABLE', message: 'The capture AI is not configured.' });
    const ledger = new CaptureAiLedger(ledgerPath);
    const bound = captureAiBoundUsd(files.length);
    let token: string;
    try {
      token = await ledger.reserve(bound, request.kind);
    } catch (error) {
      this.log.warn(`capture-ai ${request.kind}: refused by the ledger (${error instanceof LedgerError ? error.reason : 'error'})`);
      throw new ServiceUnavailableException({ code: 'AI_BUDGET', message: 'The capture AI budget cannot take this call.' });
    }

    const { system, text } = captureAiPrompt(request, files.length);
    let result;
    try {
      result = await this.client.call(system, text, stills.map((still) => ({ data: still.toString('base64') })));
    } catch (error) {
      const code = error instanceof CaptureAiCallError ? error.code : 'AI_UNAVAILABLE';
      // The provider may have billed part of it: the bound stays.
      await this.settle(ledger, token, bound, `${request.kind} ${code.toLowerCase()}, bound kept`);
      this.log.warn(`capture-ai ${request.kind}: ${code}`);
      if (code === 'AI_TIMEOUT') throw new GatewayTimeoutException({ code, message: 'The capture AI did not answer in time.' });
      throw new ServiceUnavailableException({ code, message: 'The capture AI could not be reached.' });
    }

    let usd = bound;
    try {
      usd = usdOf(aiCostMicroUsd(CAPTURE_AI_MODEL, result.usage));
    } catch {
      // Usage the price table cannot read: keep the bound.
    }
    const answer = result.text === null ? null : parseCaptureAiAnswer(request.kind, result.text);
    await this.settle(ledger, token, usd, `${request.kind} ${answer ? 'ok' : 'invalid answer'} ${result.ms} ms`);
    this.log.log(`capture-ai ${request.kind}: ${answer ? 'ok' : `invalid answer (stop ${result.stopReason ?? 'none'})`} ${result.ms} ms ${usd.toFixed(6)} USD`);
    if (!answer) throw new BadGatewayException({ code: 'AI_INVALID_ANSWER', message: 'The capture AI gave no usable answer.' });
    return { kind: request.kind, answer, usd, ms: result.ms };
  }

  private request(value: unknown): CaptureAiRequest {
    const invalid = () => new BadRequestException({ code: 'AI_REQUEST_INVALID', message: 'The "request" field is missing or invalid.' });
    if (typeof value !== 'string' || Buffer.byteLength(value) > CAPTURE_AI_MAX_REQUEST_BYTES) throw invalid();
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { throw invalid(); }
    const request = parseCaptureAiRequest(parsed);
    if (!request) throw invalid();
    return request;
  }

  /**
   * A JPEG (by its first bytes, before sharp reads its header) whose long side is at most 1024 px, re-encoded upright with
   * no metadata (CLO (c): an incidental transfer of a product crop, so no EXIF place, time or device goes to the model).
   */
  private async checkImage(buffer: Buffer): Promise<Buffer> {
    const invalid = () => new BadRequestException({ code: 'AI_IMAGE_INVALID', message: 'Each still must be a JPEG.' });
    if (buffer.length < JPEG_MAGIC.length || !buffer.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) throw invalid();
    let meta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
    try { meta = await sharp(buffer).metadata(); } catch { throw invalid(); }
    if (meta.format !== 'jpeg' || !meta.width || !meta.height) throw invalid();
    if (Math.max(meta.width, meta.height) > CAPTURE_AI_MAX_IMAGE_SIDE) {
      throw new BadRequestException({ code: 'AI_IMAGE_TOO_LARGE', message: `Each still's long side must be at most ${CAPTURE_AI_MAX_IMAGE_SIDE} px.` });
    }
    try {
      // sharp writes no metadata unless asked; `rotate()` first applies the EXIF orientation it then drops.
      return await sharp(buffer).rotate().jpeg({ quality: 90 }).toBuffer();
    } catch {
      throw invalid();
    }
  }

  private async settle(ledger: CaptureAiLedger, token: string, usd: number, label: string): Promise<void> {
    try {
      await ledger.settle(token, usd, label);
    } catch (error) {
      // The bound stays written as spent, which only over-counts.
      this.log.error(`capture-ai: the ledger entry could not be settled (${error instanceof LedgerError ? error.reason : 'error'}); its bound stays`);
    }
  }
}
