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
  captureAiRefusalOf,
  parseCaptureAiRequest,
  readCaptureAiAnswer,
  type CaptureAiAnswer,
  type CaptureAiKind,
  type CaptureAiRequest,
  type CaptureAiView,
} from '@keyif/photo-model';
import sharp from 'sharp';
import { aiCostMicroUsd } from '../ai/ai-pricing';
import { AppConfigService } from '../config/app-config.service';
import { CaptureAiCallError, CaptureAiClient } from './product-capture-ai.client';
import { CaptureAiLedger, LedgerError } from './product-capture-ai.ledger';
import { CAPTURE_DISABLED, type CaptureUpload } from './product-capture.service';

/** §20.3's bound per still: a 768 px still is about 800 tokens; twice that covers a 1024 px one. */
export const CAPTURE_AI_IMAGE_TOKEN_BOUND = 1_600;
/**
 * The system and user text of either call (measured under it: `capture-ai.test.ts` in @keyif/photo-model). §21.8: raised
 * from 1500 for §21's face convention and armchair rule. §22.5's view convention keeps it: the longest recognise text is
 * 5657 characters (5607 before §23 P1.7's `bottom`), under the test's 6000 (about 3 characters a token).
 */
export const CAPTURE_AI_TEXT_TOKEN_BOUND = 2_000;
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

/**
 * The reserved upper bound of a call with this many stills (USD): stills × CAPTURE_AI_IMAGE_TOKEN_BOUND (1600 each) input
 * tokens, CAPTURE_AI_TEXT_TOKEN_BOUND (2000) text tokens and 300 output. §22.8 (design §12, §22.7 M7): the system block is
 * cached (`cache_control: ephemeral`), and a cache write costs 1.25× the input rate, so the whole text bound (the system
 * text is part of it) is priced at the cache-write rate: no call's usage can pass the reserve (Haiku 5.5, one still:
 * 0.000560 USD, was 0.000510). Pricing the user text as written too only over-reserves.
 */
export function captureAiBoundUsd(images: number): number {
  return usdOf(aiCostMicroUsd(CAPTURE_AI_MODEL, { inputTokens: images * CAPTURE_AI_IMAGE_TOKEN_BOUND, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: CAPTURE_AI_TEXT_TOKEN_BOUND }));
}

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

/** §21.6: the reason's head that is logged (model text only). */
export const CAPTURE_AI_LOG_REASON = 120;

/**
 * §21.6: what the structured log keeps of an answer: the model's own output, never the seller's hints, the product name
 * or a still. Recognise: the template, the parts, the confidence, the faces and the first 120 characters of the reason;
 * guide: blurred, the parts seen, the face and the side or part it names next (not its reason). §22.5: the faces are the
 * ones worked out (`captureAiFaceOf`); the model's own words ride along (`views`: `view/frontEdge` per still for
 * recognise; `view` and `frontEdge` for guide) for the diagnostics. They never go to the phone.
 */
export function captureAiLogOf(answer: CaptureAiAnswer, views: readonly CaptureAiView[] = []): Record<string, unknown> {
  if ('template' in answer) {
    return {
      template: answer.template, parts: answer.parts, confidence: answer.confidence, reason: answer.reason.slice(0, CAPTURE_AI_LOG_REASON),
      faces: answer.faces.map((f) => `${f.face}/${f.faceYawDeg}/${f.faceConfidence}`),
      views: views.map((v) => `${v.view}/${v.frontEdge}`),
    };
  }
  const next = answer.next === null ? null : 'side' in answer.next ? `side:${answer.next.side}` : `part:${answer.next.part}`;
  return {
    blurred: answer.blurred, partsSeen: answer.partsSeen, face: answer.face, faceYawDeg: answer.faceYawDeg, faceConfidence: answer.faceConfidence, next,
    view: views[0]?.view ?? null, frontEdge: views[0]?.frontEdge ?? null,
  };
}

/**
 * OC-12 §20.3, TEST ONLY (CLO NO-GO for real vendors stays: docs/tasks/capture/OC-12-clo-opinion.md): the capture flow's two
 * low-cost calls. Nothing is stored; the stills are sent to the model and dropped. No user id, world map or depth goes to the
 * model. The log has the kind, the outcome, the time, the cost and (§21.6, superseding §20.6) the model's own answer fields
 * (`captureAiLogOf`); never a still, a hint, the product name or a user id.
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
    // §21.2: a recognise answer has one face per still sent. §22.5: the model says view and frontEdge; the face is worked
    // out, and only the route shape (`answer`) goes to the phone.
    const reading = result.text === null ? null : readCaptureAiAnswer(request.kind, result.text, files.length);
    const answer = reading?.answer ?? null;
    await this.settle(ledger, token, usd, `${request.kind} ${answer ? 'ok' : 'invalid answer'} ${result.ms} ms`);
    // §23 P1.8: a refused answer logs the rule that failed and its key names (`captureAiRefusalOf`), never its text.
    const refusal = reading || result.text === null ? null : captureAiRefusalOf(request.kind, result.text, files.length);
    this.log.log({
      event: 'capture_ai.answer', kind: request.kind, outcome: answer ? 'ok' : 'invalid_answer', ms: result.ms, usd: Number(usd.toFixed(6)),
      ...(reading ? captureAiLogOf(reading.answer, reading.views) : {
        stop: result.stopReason ?? 'none',
        rule: result.text === null ? 'stop' : refusal?.rule ?? 'unknown',
        keys: refusal?.keys ?? [],
      }),
    });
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
