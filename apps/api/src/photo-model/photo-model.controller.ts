import {
  BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, Res, UseFilters,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request, type Response } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { PrivateImageErrorFilter, sendPrivateImage, sendPrivateModel } from '../common/private-image.response';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { ACCEPT_STATEMENTS, type AcceptStatement } from './accept-rules';
import { CORRECTION_COUNT_KEYS, SIZE_MISMATCH_OPTIONS, type MarkRect } from './correction';
import { PhotoModelAcceptService } from './photo-model-accept.service';
import { parseStartPhotoModelBody, PhotoModelService } from './photo-model.service';
import { PHOTO_MODEL_ENGINES, type PhotoModelEngine } from './run-state';
import { PHOTO_MODEL_VIEWS, type PhotoModelView } from './storage-keys';
import {
  VENDOR_CAP_OPTIONS, VENDOR_CHECK_ACTIONS, VENDOR_CHECK_SOURCES, VENDOR_CORRECTION_LAYERS, VENDOR_FRAME_REASONS, VENDOR_ROUND_STATES, VENDOR_RUN_REASONS, VENDOR_RUN_STATUSES, VENDOR_RUN_STEPS,
  type VendorCheckSource, type VendorCheckView, type VendorFrameReason,
  type VendorCreditsView, type VendorLimitsView, type VendorPhotoModelView, type VendorQuestionView, type VendorRoundAnswerView, type VendorRoundPointView, type VendorRoundView, type VendorRunView,
  type VendorVersionView,
} from './vendor-projection';

const LEVELS = ['FAIL', 'FLAG', 'OK', 'NOT_CHECKED'];
const BANDS = ['GOOD', 'NEEDS_WORK', 'RESHOOT'];

class PhotoModelCheckResponse implements VendorCheckView {
  @ApiProperty({ description: 'The check\'s code; a client leaves out a code it has no text for' }) code!: string;
  @ApiProperty({ description: 'size, structure, frame, detail, materials, file, photos or counts (counts stated by the vendor that no check counted)' }) layer!: string;
  @ApiProperty({ enum: LEVELS, description: 'FAIL blocks acceptance until the vendor answers or confirms; FLAG is shown; NOT_CHECKED: nothing checked this layer' })
  level!: VendorCheckView['level'];
  @ApiProperty({ description: 'The row opens a question to the vendor' }) question!: boolean;
  @ApiProperty({ description: 'The row asks for a photo (a close-up, or a missing view)' }) reshoot!: boolean;
  @ApiPropertyOptional({
    enum: [...VENDOR_FRAME_REASONS],
    description: 'Only on a FRAME_UNMEASURED row that is NOT_CHECKED: why the frame is not measured. Plan rule 32(f): a scan is never the photo route\'s measurement, and a stored scan reason reads NOT_MEASURED',
  })
  reason?: VendorFrameReason;
  @ApiPropertyOptional({
    enum: [...VENDOR_CHECK_SOURCES], isArray: true,
    description: 'Only on a COUNT_DIFFERS or PARTS_REMOVED row that is FAIL or FLAG: what it found. COUNT_DIFFERS: STATED (the stated leg count), SCAN (legacy, on versions made before plan rule 32(f): fewer bars on the floor than the scan\'s feet). ' +
      'PARTS_REMOVED: PARTS (parts that disappeared), FRAME_BARS (fewer bars than the measured frame corrected), FRAME_BARS_DRAFTED (fewer pieces than the drafted frame: a FLAG)',
  })
  sources?: VendorCheckSource[];
  @ApiProperty({
    enum: [...VENDOR_CHECK_ACTIONS],
    description:
      'What the vendor can do about the row, from the row alone: ANSWER (the row opens a question of its code; look for it among the version\'s questions), CORRECT (change it with a correction, or confirm ' +
      'the product is like this), RESHOOT (add the photo asked for), TEAM (a fault of the system, not of the product or the photos: the team looks at it; ' +
      'nothing the vendor does changes it), NONE',
  })
  action!: VendorCheckView['action'];
}

class PhotoModelRenderResponse {
  @ApiProperty({ enum: [...PHOTO_MODEL_VIEWS] }) view!: PhotoModelView;
  @ApiProperty({ description: 'The route of this API (from /api/v1) that answers the image (PNG) to the product\'s vendor; fetch it with the session, it is never a storage link' })
  path!: string;
}

class PhotoModelVersionResponse implements VendorVersionView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: [...PHOTO_MODEL_ENGINES], description: 'OC-17: the engine that made the version' }) engine!: PhotoModelEngine;
  @ApiProperty({ type: 'integer', description: 'The version\'s number in its run, from 1: its order in time, nothing else' }) n!: number;
  @ApiProperty({ type: 'string', format: 'uuid', nullable: true, description: 'The version this one was made from (the round\'s base); null for the first model' })
  parentVersionId!: string | null;
  @ApiProperty({ enum: ['FIRST', 'CORRECTION', 'ANSWER', 'PHOTOS_ADDED'] }) origin!: string;
  @ApiProperty({ type: 'string', enum: ['FRAME', 'PARTS', 'SURFACE'], nullable: true }) layer!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ enum: BANDS, description: 'From the checks alone: RESHOOT when a check asks for a photo, NEEDS_WORK when a check failed or a question is open, else GOOD' })
  band!: VendorVersionView['band'];
  @ApiProperty({ type: [PhotoModelCheckResponse] }) checks!: VendorCheckView[];
  @ApiProperty({ type: [String], description: 'Layers nothing checked: the vendor compares these with the photos' }) uncheckedLayers!: string[];
  @ApiProperty({ type: [PhotoModelRenderResponse], description: 'The six views; empty once the files are deleted' }) renders!: VendorVersionView['renders'];
  @ApiProperty({ type: 'string', nullable: true, description: 'The route of this API that answers the GLB to the product\'s vendor; null once the files are deleted' })
  glbPath!: string | null;
  @ApiProperty() accepted!: boolean;
  @ApiPropertyOptional({
    enum: ['FRAME', 'PARTS'],
    description: 'Only on a version of layer FRAME: FRAME when the frame layer took the round, PARTS when it ran as a parts correction (the frame guarantee did not apply)',
  })
  ranAs?: VendorVersionView['ranAs'];
}

class PhotoModelQuestionResponse implements VendorQuestionView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: 'string', format: 'uuid', nullable: true, description: 'Null for the size question, which belongs to the run' }) versionId!: string | null;
  @ApiProperty({ enum: ['CHECK', 'MODEL'] }) source!: VendorQuestionView['source'];
  @ApiProperty({ description: 'A check\'s question has its text in the client, by this code' }) code!: string;
  @ApiProperty({ enum: ['COUNT', 'CHOICE', 'YES_NO', 'TEXT'] }) kind!: VendorQuestionView['kind'];
  @ApiProperty({ type: [String] }) options!: string[];
  @ApiProperty({ type: 'integer', nullable: true, description: 'The photo of the set the question is about' }) photoIndex!: number | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Only for source MODEL: the sentence as it was written for this product. Untrusted text: show it as plain text' })
  text!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: { oneOf: [{ type: 'number' }, { type: 'boolean' }] }, description: 'Numbers and flags for the question\'s text' })
  params!: Record<string, number | boolean>;
}

class PhotoModelRunResponse implements VendorRunView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: [...PHOTO_MODEL_ENGINES], description: 'OC-17: the run\'s engine, chosen at its start' }) engine!: PhotoModelEngine;
  @ApiProperty({ type: 'string', nullable: true, maxLength: 200, description: 'OC-21: the material hint given at the start (e.g. "ayaklar şampanya altını #CDB696"); null without one. Untrusted text: show it as plain text' })
  hint!: string | null;
  @ApiProperty({ enum: [...VENDOR_RUN_STATUSES] }) status!: VendorRunView['status'];
  @ApiProperty({ type: 'string', enum: [...VENDOR_RUN_STEPS], nullable: true, description: 'Where a working or waiting run is' }) step!: VendorRunView['step'];
  @ApiProperty({ type: 'string', enum: [...VENDOR_RUN_REASONS], nullable: true, description: 'Why the run ended, or why its last round failed while earlier versions stand' })
  reason!: VendorRunView['reason'];
  @ApiPropertyOptional({ enum: ['CONFIGURATION'], description: 'OC-27, test stacks only (PHOTO_MODEL_TEST_STACK_REASONS): the reason comes from a configuration fault of the deployment (a bad or missing AI key, an unpriced model). Never sent on the live stack' })
  failureClass?: VendorRunView['failureClass'];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'WAITING_BUDGET: when the run goes on by itself' }) resumeAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) finishedAt!: string | null;
  @ApiProperty({ format: 'date-time', description: 'When the run\'s renders and file are deleted at the latest (with the photo set); a version must be accepted before' })
  expiresAt!: string;
  @ApiProperty() filesPurged!: boolean;
  @ApiProperty() canCancel!: boolean;
  @ApiProperty({ description: 'An accepted model of this run is on its way to or in the team\'s review: corrections, answers, added photos, cancel and accept answer 409 PHOTO_MODEL_IN_REVIEW meanwhile' })
  inReview!: boolean;
  @ApiProperty({ type: [PhotoModelVersionResponse], description: 'Rendered versions, newest first' }) versions!: VendorVersionView[];
  @ApiProperty({ type: [PhotoModelQuestionResponse], description: 'Open questions of the newest version, and the size question while the run waits for it' })
  questions!: VendorQuestionView[];
  @ApiProperty({ type: () => [PhotoModelRoundResponse], description: 'Part 9: the run\'s rounds after the first, oldest first (a round not stored yet last)' })
  rounds!: VendorRoundView[];
}

class PhotoModelRectResponse implements MarkRect {
  @ApiProperty({ description: 'Left edge, a share of the image width (0 to 1)' }) x!: number;
  @ApiProperty({ description: 'Top edge, a share of the image height (0 to 1)' }) y!: number;
  @ApiProperty({ description: 'Width, a share of the image width; x + w ≤ 1' }) w!: number;
  @ApiProperty({ description: 'Height, a share of the image height; y + h ≤ 1' }) h!: number;
}
class PhotoModelPhotoMarkResponse {
  @ApiProperty({ type: 'integer', description: 'The photo\'s number in the set, from 0' }) index!: number;
  @ApiProperty({ type: PhotoModelRectResponse }) rect!: MarkRect;
}
class PhotoModelRenderMarkResponse {
  @ApiProperty({ format: 'uuid', description: 'The version whose view was marked (the round\'s base)' }) versionId!: string;
  @ApiProperty({ enum: [...PHOTO_MODEL_VIEWS] }) view!: PhotoModelView;
  @ApiProperty({ type: PhotoModelRectResponse }) rect!: MarkRect;
}
const COUNT_SCHEMA = { type: 'object', additionalProperties: { type: 'integer', minimum: 0, maximum: 99 } } as const;
const COUNT_KEYS_TEXT = `keys ${CORRECTION_COUNT_KEYS.join(', ')}; whole numbers 0 to 99`;
/** One field by the question's kind: `{ count }` | `{ choice }` | `{ yes }` | `{ text }`. */
const ANSWER_SCHEMA = { type: 'object', additionalProperties: { oneOf: [{ type: 'integer' }, { type: 'string' }, { type: 'boolean' }] } } as {
  type: 'object'; additionalProperties: { oneOf: { type: string }[] };
};
class PhotoModelRoundPointResponse implements VendorRoundPointView {
  @ApiProperty({ description: 'The vendor\'s own sentence, as stored (control characters taken out)' }) text!: string;
  @ApiProperty({ type: PhotoModelPhotoMarkResponse, nullable: true }) photo!: VendorRoundPointView['photo'];
  @ApiProperty({ type: PhotoModelRenderMarkResponse, nullable: true }) render!: VendorRoundPointView['render'];
  @ApiProperty({ ...COUNT_SCHEMA, nullable: true, description: `Stated counts by closed key (${COUNT_KEYS_TEXT})` }) counts!: VendorRoundPointView['counts'];
}
class PhotoModelRoundAnswerResponse implements VendorRoundAnswerView {
  @ApiProperty({ format: 'uuid' }) questionId!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: ['COUNT', 'CHOICE', 'YES_NO', 'TEXT'] }) kind!: VendorRoundAnswerView['kind'];
  @ApiProperty({ ...ANSWER_SCHEMA, description: 'The answer as given: { count } | { choice } | { yes } | { text }' }) answer!: VendorRoundAnswerView['answer'];
  @ApiProperty({ type: 'string', nullable: true, description: 'The question as it was shown, for a MODEL question (untrusted text: show it as plain text); null for a CHECK question (its text is the client\'s, by code)' })
  text!: string | null;
}
class PhotoModelRoundResponse implements VendorRoundView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['CORRECTION', 'ANSWER', 'PHOTOS_ADDED'] }) origin!: VendorRoundView['origin'];
  @ApiProperty({ type: 'string', enum: ['FRAME', 'PARTS', 'SURFACE'], nullable: true }) layer!: VendorRoundView['layer'];
  @ApiProperty({ type: 'string', format: 'uuid', nullable: true, description: 'The version the round started from' }) baseVersionId!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'When it was sent; null for a working round with nothing stored yet' }) createdAt!: string | null;
  @ApiProperty({ enum: [...VENDOR_ROUND_STATES], description: 'WORKING: under way; DONE: it made versionId; FAILED: it made no version (the run is READY again with run.reason; the round is counted)' })
  state!: VendorRoundView['state'];
  @ApiProperty({
    type: 'string', enum: [...VENDOR_RUN_REASONS], nullable: true,
    description: 'Why a FAILED round failed (the words of run.reason); null for other states, and null when nothing stored says it (an earlier round that failed before its render)',
  })
  reason!: VendorRoundView['reason'];
  @ApiPropertyOptional({
    type: 'string', enum: ['FRAME', 'PARTS'], nullable: true,
    description: 'Only on a round of layer FRAME: FRAME when the frame layer took the round, PARTS when it ran as a parts correction, read from the version it wrote (also a FAILED one); null when no version of the round is stored (working, or failed before its render)',
  })
  ranAs?: VendorRoundView['ranAs'];
  @ApiProperty({ type: 'string', format: 'uuid', nullable: true, description: 'The version the round made' }) versionId!: string | null;
  @ApiProperty({ type: 'integer', nullable: true }) versionN!: number | null;
  @ApiProperty({ type: [PhotoModelRoundPointResponse], description: 'A CORRECTION\'s points, in the vendor\'s order' }) points!: VendorRoundPointView[];
  @ApiProperty({ type: [PhotoModelRoundAnswerResponse], description: 'An ANSWER round\'s answers' }) answers!: VendorRoundAnswerView[];
}

class PhotoModelLimitsResponse implements VendorLimitsView {
  @ApiProperty({ type: 'integer' }) roundsLeft!: number;
  @ApiProperty({ enum: ['AVAILABLE', 'USED_UP'], description: 'What the product may still use, in words: USED_UP once no round may start for it. Never an amount' })
  allowance!: VendorLimitsView['allowance'];
  @ApiProperty({ type: 'string', enum: ['ROUNDS', 'SPEND'], nullable: true, description: 'Which cap stops a new round, or null' }) reached!: VendorLimitsView['reached'];
  @ApiProperty({ enum: [...VENDOR_CAP_OPTIONS], isArray: true, description: 'What the vendor can do once a cap is reached: accept a version that exists, or ask the team; empty otherwise' })
  whenReached!: VendorLimitsView['whenReached'];
  @ApiProperty({ description: 'A correction, answers or added photos would be taken as a round now' }) canCorrect!: boolean;
  @ApiProperty({ enum: [...VENDOR_CORRECTION_LAYERS], isArray: true, description: 'The layers a correction may name' })
  layers!: VendorLimitsView['layers'];
}

class PhotoModelStartPricesResponse {
  @ApiProperty({ type: 'integer' }) FAST!: number;
  @ApiProperty({ type: 'integer' }) DETAILED!: number;
}

class PhotoModelCreditsResponse implements VendorCreditsView {
  @ApiProperty({ type: 'integer', description: 'The credits the vendor can spend now' }) balance!: number;
  @ApiProperty({ type: PhotoModelStartPricesResponse, description: 'What a new model costs, per engine' }) start!: PhotoModelStartPricesResponse;
  @ApiProperty({ type: 'integer', description: 'What the next correction of this run costs; 0 = free' }) correction!: number;
}

export class PhotoModelResponse implements VendorPhotoModelView {
  @ApiProperty({ type: PhotoModelRunResponse, nullable: true, description: 'The product\'s live run, else its latest ended one, else null' }) run!: VendorRunView | null;
  @ApiProperty({ enum: [...PHOTO_MODEL_ENGINES], isArray: true, description: 'OC-17: the engines this vendor may start a run with now, the default first (what a start without an engine gets)' })
  engines!: PhotoModelEngine[];
  @ApiProperty({ type: 'integer', description: 'Correction rounds the product may still start, over all of its runs' }) roundsLeft!: number;
  @ApiProperty({ description: 'The product has no live run (false also while its accepted model is on its way, in review or approved and the run is ending)' }) canStart!: boolean;
  @ApiProperty({ type: PhotoModelCreditsResponse, description: 'OC-36: the vendor\'s credits and the prices' }) credits!: VendorCreditsView;
  @ApiProperty({ type: PhotoModelLimitsResponse, description: 'Part 9: the product\'s caps in words, and what the vendor can do' }) limits!: VendorLimitsView;
}

// ------------------------------------------------------------------------------------------------- part 9: request bodies

class PhotoModelCorrectionPointBody {
  @ApiProperty({ maxLength: 300, description: 'One sentence in the vendor\'s language, at most 300 characters after control and invisible characters are taken out' }) text!: string;
  @ApiPropertyOptional({ type: PhotoModelPhotoMarkResponse, nullable: true, description: 'A rectangle on a photo of the live set' }) photo?: VendorRoundPointView['photo'];
  @ApiPropertyOptional({ type: PhotoModelRenderMarkResponse, nullable: true, description: 'A rectangle on one of the six views of the base version' }) render?: VendorRoundPointView['render'];
  @ApiPropertyOptional({ ...COUNT_SCHEMA, nullable: true, description: `Stated counts (${COUNT_KEYS_TEXT}); BARS_AT_MARK needs a mark` }) counts?: VendorRoundPointView['counts'];
}
/** OC-17 (spec §4): the optional body of "build my model". */
export class PhotoModelStartBody {
  @ApiPropertyOptional({ enum: [...PHOTO_MODEL_ENGINES], description: 'Left out (or no body at all): DETAILED when `engines` of the GET lists it, else FAST' }) engine?: PhotoModelEngine;
  @ApiPropertyOptional({ maxLength: 200, description: 'OC-21: an optional material hint, one line of at most 200 characters (a hex colour such as #CDB696 for a named part is used exactly by the DETAILED engine)' }) hint?: string;
}
export class PhotoModelCorrectionBody {
  @ApiProperty({ enum: ['PARTS', 'SURFACE', 'FRAME'], description: 'One layer per round. FRAME runs as a PARTS round restricted to the frame\'s parts (plan rule 32(f): no scan measures the frame)' }) layer!: string;
  @ApiProperty({ type: [PhotoModelCorrectionPointBody], minItems: 1, maxItems: 5 }) points!: PhotoModelCorrectionPointBody[];
  @ApiPropertyOptional({ format: 'uuid', description: 'The version to correct (any rendered version of the run: that is how a vendor goes back); default the newest' }) baseVersionId?: string;
}
class PhotoModelAnswerBody {
  @ApiProperty({ format: 'uuid' }) questionId!: string;
  @ApiProperty({ ...ANSWER_SCHEMA, description: 'By the question\'s kind: { count } | { choice } (one of its options) | { yes } | { text } (a sentence of at most 300 characters); nothing beside the one field' })
  answer!: unknown;
}
export class PhotoModelAnswersBody {
  @ApiProperty({ type: [PhotoModelAnswerBody], minItems: 1, maxItems: 5 }) answers!: PhotoModelAnswerBody[];
  @ApiPropertyOptional({ format: 'uuid', description: 'The newest rendered version, whose questions are answered; refused when it is not the newest' }) versionId?: string;
}
class PhotoModelSizeBody {
  @ApiProperty({ description: 'metres, 0.01 to 20' }) width!: number;
  @ApiProperty({ description: 'metres, 0.01 to 20' }) depth!: number;
  @ApiProperty({ description: 'metres, 0.01 to 20' }) height!: number;
}
export class PhotoModelSizeAnswerBody {
  @ApiProperty({ enum: [...SIZE_MISMATCH_OPTIONS] }) choice!: string;
  @ApiPropertyOptional({ type: PhotoModelSizeBody, description: 'Required for NEW_SIZE' }) size?: PhotoModelSizeBody;
}

const CONFIRMATION_SCHEMA = { type: 'object' as const, additionalProperties: { type: 'string', enum: [...ACCEPT_STATEMENTS] } };
const TICK_SCHEMA = { type: 'object' as const, additionalProperties: { type: 'boolean', enum: [true] } };
export class PhotoModelAcceptBody {
  @ApiPropertyOptional({
    ...CONFIRMATION_SCHEMA,
    description: 'Part 10: for each failed check (level FAIL) whose question was not answered: its code -> "PRODUCT_IS_LIKE_THIS" (the vendor confirms the product is like ' +
      'this) or "ACCEPTED_AS_IS" (a row whose action is TEAM: the vendor accepts it as it is). Either word confirms the code; the statement RECORDED is the ' +
      'server\'s own, from the version\'s rows: ACCEPTED_AS_IS when every FAIL row of the code is TEAM, else PRODUCT_IS_LIKE_THIS. Only codes of this version\'s FAIL rows.',
  })
  confirmations?: Record<string, AcceptStatement>;
  @ApiPropertyOptional({ ...TICK_SCHEMA, description: 'Part 10: for each unchecked layer (version.uncheckedLayers): layer -> true (compared with the photos). Only this version\'s unchecked layers.' })
  comparedLayers?: Record<string, true>;
}

const GATES = '503 PHOTO_MODEL_UNAVAILABLE (switched off); 403 PHOTO_MODEL_NOT_OPEN (the vendor is not on the list yet)';
/**
 * Budgets per signed-in account and minute, beside the per-address ones of `@Throttle`: starts and cancels; renders (six per
 * version, a compare view of two versions, a page reloaded a few times); model files (several MiB each).
 */
export const STARTS_PER_MINUTE = 10;
export const RENDERS_PER_MINUTE = 120;
export const GLBS_PER_MINUTE = 30;
/** Part 9: corrections, answers and the size answer, per account and minute (each can start paid calls). */
export const ROUNDS_PER_MINUTE = 10;
/** Part 10: accepts per account and minute (each copies a model file of several MiB). */
export const ACCEPTS_PER_MINUTE = 10;

/**
 * OC-10a part 7: the vendor's routes of the photo model job. Authorised as the photo-set routes (an approved vendor's
 * member, the product the vendor's own OBJECT product; a cross-tenant attempt is logged), and open only for the vendors
 * named in `PHOTO_MODEL_VENDOR_IDS`. Nothing here returns a draft, a build report, a prompt, a cost or a storage key; the
 * images and the GLB of a version are answered through the API as private bodies, to the product's vendor only.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/products/:productId/photo-model')
export class VendorPhotoModelController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly photoModel: PhotoModelService,
    // Part 10. Required by Nest DI; optional only for TypeScript, so the hand-built controllers of the earlier specs keep three arguments.
    private readonly accepts?: PhotoModelAcceptService,
  ) {}

  @Post('versions/:versionId/accept')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ThrottlePerUser(ACCEPTS_PER_MINUTE, 60_000)
  @ApiBody({ type: PhotoModelAcceptBody })
  @ApiOperation({
    summary:
      'Part 10: accepts a rendered version of the product\'s live run. It becomes the product\'s newest 3D model (tier TIER3_PHOTO_MODEL), is checked as an upload is and ' +
      'waits for the team\'s review; the team sees the model only from now on. Every failed check of the version must be answered or confirmed ("the product is like ' +
      'this"), and every unchecked layer ticked as compared with the photos. Answers the projection. ' +
      `${GATES}; 400 OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED, ACCEPT_BODY_INVALID, ACCEPT_CONFIRMATION_UNKNOWN, ACCEPT_LAYER_UNKNOWN (details.key); 404 when the version is not ` +
      'a version of the live run; 409 PHOTO_MODEL_NO_RUN, PHOTO_MODEL_WORKING, PHOTO_MODEL_RUN_ENDING, PHOTO_MODEL_IN_REVIEW, PHOTO_MODEL_VERSION_UNAVAILABLE, ' +
      'PHOTO_SET_CONSENT_OUTDATED, PHOTO_MODEL_ACCEPT_INCOMPLETE (details.unconfirmed: check codes; details.unconfirmedChecks: [{ code, team }], team true when the ' +
      'code is a fault of ours to accept as it is; details.unticked: layers); 503 PHOTO_MODEL_FILE_UNAVAILABLE, QUEUE_UNAVAILABLE ' +
      '(the model is kept as failed; accept again)',
  })
  @ApiOkResponse({ type: PhotoModelResponse })
  async accept(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'read');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    if (!this.accepts) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return this.accepts.accept({ vendorId, productId: product.id, versionId, userId: user.id, body });
  }

  @Get()
  @ApiOperation({
    summary:
      'The product\'s model run as its vendor sees it (poll every 2.5 s while it works): status, progress step, rendered versions with their checks, band and links, ' +
      `open questions, rounds left, and the date a waiting run goes on. Never a score or an amount. ${GATES}`,
  })
  @ApiOkResponse({ type: PhotoModelResponse })
  async read(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'read');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.view(vendorId, product.id);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  // Per account on top of the per-address budget (review of part 7, minor 7): the address budget is shared by everyone behind one NAT.
  @ThrottlePerUser(STARTS_PER_MINUTE, 60_000)
  @ApiOperation({
    summary:
      '"Build my model": starts a run from the product\'s photo set and its declared size (plan rule 32(f): the product\'s scan is never used). Nothing starts without this call. ' +
      `${GATES}; 503 PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, PHOTO_MODEL_PAUSED; 400 OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED (the caller's consent, text version 2 or later); ` +
      '409 PRODUCT_SIZE_REQUIRED, PHOTO_SET_REQUIRED, PHOTO_SET_BUSY, PHOTO_SLOTS_MISSING (details.missing), PHOTO_SET_CONSENT_OUTDATED, PHOTO_MODEL_RUN_EXISTS, ' +
      'PHOTO_MODEL_DAY_LIMIT (3 runs per product and 10 per vendor a day), PHOTO_MODEL_PRODUCT_LIMIT (the product\'s cap over all of its runs), ' +
      'PHOTO_MODEL_PREVIOUS_RUN_ENDING (details.retryAt). OC-17: the body is optional, { engine?: FAST | DETAILED, hint?: string (OC-21, one line, at most 200 characters) } and nothing else (400 PHOTO_MODEL_START_INVALID, details.field engine or hint); ' +
      'a named DETAILED that may not start is 409 PHOTO_MODEL_ENGINE_UNAVAILABLE, or 503 PHOTO_MODEL_PAUSED while it is paused',
  })
  @ApiBody({ type: PhotoModelStartBody, required: false })
  @ApiCreatedResponse({ type: PhotoModelResponse })
  async start(
    @VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() body: unknown, @CurrentUser() user: AuthUser, @Req() req: Request,
  ): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'start');
    // OC-17 (rev 3.1): no body (the phone), an empty body and {} all mean "no engine named".
    const { engine, hint } = parseStartPhotoModelBody(body ?? {});
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.start({ vendorId, productId: product.id, userId: user.id, engine, ...(hint ? { hint } : {}) });
  }

  @Post('cancel')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ThrottlePerUser(STARTS_PER_MINUTE, 60_000)
  @ApiOperation({
    summary: `Cancels the product's live run; its renders and file are deleted soon after. ${GATES}; 409 PHOTO_MODEL_NO_RUN, PHOTO_MODEL_IN_REVIEW`,
  })
  @ApiOkResponse({ type: PhotoModelResponse })
  async cancel(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'read');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.cancel({ vendorId, productId: product.id });
  }

  @Post('corrections')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ThrottlePerUser(ROUNDS_PER_MINUTE, 60_000)
  @ApiBody({ type: PhotoModelCorrectionBody })
  @ApiOperation({
    summary:
      'Part 9: a correction round: 1 to 5 points of ONE layer (PARTS, SURFACE or FRAME), each one sentence (≤ 300 characters) with an optional photo rectangle, ' +
      'an optional rectangle on one of the six views of the base version and optional closed counts. Makes ONE new version from the base (default: the newest). ' +
      'Part 8 and plan rule 32(f): a FRAME round runs as a PARTS round restricted to the frame\'s parts (no scan measures the frame; its version\'s FRAME_UNMEASURED row is NOT_CHECKED). ' +
      'Rectangles are shares (0 to 1) of the photo or the render. Answers the projection. ' +
      `${GATES}; 503 PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, PHOTO_MODEL_PAUSED; 400 OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED, ROUND_INVALID, LAYER_INVALID, LAYERS_MIXED, POINTS_COUNT, ` +
      'TEXT_INVALID, PHOTO_MARK_INVALID, RENDER_MARK_INVALID, COUNTS_INVALID, BASE_INVALID (each with `field`); 409 PHOTO_MODEL_NO_RUN, PHOTO_MODEL_IN_REVIEW, PHOTO_MODEL_WORKING (a round ' +
      'is under way), PHOTO_MODEL_RUN_ENDING, PHOTO_MODEL_CAP_REACHED (details.reason ROUNDS | SPEND, details.options ACCEPT_EXISTING, ASK_TEAM)',
  })
  @ApiCreatedResponse({ type: PhotoModelResponse })
  async correct(
    @VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() body: Record<string, unknown>, @CurrentUser() user: AuthUser, @Req() req: Request,
  ): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'start');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.queueCorrection({ vendorId, productId: product.id, userId: user.id, body });
  }

  @Post('answers')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ThrottlePerUser(ROUNDS_PER_MINUTE, 60_000)
  @ApiBody({ type: PhotoModelAnswersBody })
  @ApiOperation({
    summary:
      'Part 9: answers to open questions of the newest rendered version, as one round (one new version). Closed answers by kind: { count } 0 to 99, { choice } one of the ' +
      'question\'s options, { yes }; { text } is one sentence of at most 300 characters. Each entry is exactly { questionId, answer }. Answers the projection. ' +
      `${GATES}; 503 PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, PHOTO_MODEL_PAUSED; 400 OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED, ANSWERS_INVALID, BASE_INVALID, ` +
      'QUESTION_UNKNOWN, ANSWER_INVALID (both with details.questionId); 409 PHOTO_MODEL_NO_RUN, PHOTO_MODEL_IN_REVIEW, PHOTO_MODEL_WORKING, PHOTO_MODEL_RUN_ENDING, PHOTO_MODEL_CAP_REACHED',
  })
  @ApiCreatedResponse({ type: PhotoModelResponse })
  async answer(
    @VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() body: Record<string, unknown>, @CurrentUser() user: AuthUser, @Req() req: Request,
  ): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'start');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.answerQuestions({ vendorId, productId: product.id, userId: user.id, body });
  }

  @Post('size-answer')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ThrottlePerUser(ROUNDS_PER_MINUTE, 60_000)
  @ApiBody({ type: PhotoModelSizeAnswerBody })
  @ApiOperation({
    summary:
      'Legacy (plan rule 32(f): the run no longer compares the size with a scan, so no run waits for the size and this route answers 409 PHOTO_MODEL_NOT_WAITING). ' +
      'Part 9: the answer to the size question while the run waits for it (WAITING_ANSWER): KEEP_ENTERED, USE_SCAN (the scan\'s long and short side go to the larger and the ' +
      'smaller of the declared width and depth) or NEW_SIZE with `size` in metres. A changed size is the product\'s own (the listing and the model check read it). Not a round. ' +
      `${GATES}; 503 PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, PHOTO_MODEL_PAUSED; 400 OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED, SIZE_ANSWER_INVALID, SIZE_INVALID, SIZE_SCAN_UNKNOWN, ` +
      'OPENING_SPEC_INVALID; 409 PHOTO_MODEL_NO_RUN, PHOTO_MODEL_IN_REVIEW, PHOTO_MODEL_NOT_WAITING. Until the size check is calibrated no run waits for the size, and ' +
      'this route answers 409 PHOTO_MODEL_NOT_WAITING for every call.',
  })
  @ApiOkResponse({ type: PhotoModelResponse })
  async answerSize(
    @VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() body: Record<string, unknown>, @CurrentUser() user: AuthUser, @Req() req: Request,
  ): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'start');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.answerSize({ vendorId, productId: product.id, userId: user.id, body });
  }

  @Get('versions/:versionId/renders/:view')
  // Errors of this route are private no-store and carry no ETag either.
  @UseFilters(PrivateImageErrorFilter)
  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  @ThrottlePerUser(RENDERS_PER_MINUTE, 60_000)
  @ApiProduces('image/png')
  @ApiOperation({
    summary:
      'One of the six renders of a rendered version, as PNG bytes through the API (never a storage link), to the product\'s vendor only. ' +
      `\`Cache-Control: private, no-store\`, no ETag, on errors too. ${GATES}; 404 when the version is not a rendered version of the product's live run, the view is unknown ` +
      'or the files are gone; 503 PHOTO_MODEL_FILE_UNAVAILABLE',
  })
  @ApiOkResponse({ description: 'The render (PNG, 768 px)', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } })
  async render(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Param('view') view: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.photoModel.assertOpen(vendorId, 'read');
    const known = PHOTO_MODEL_VIEWS.find((name) => name === view);
    if (!known) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    const file = await this.photoModel.readFile({ vendorId, productId: product.id, versionId, file: { render: known } });
    if (file.contentType !== 'image/png') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    sendPrivateImage(res, { data: file.data, contentType: file.contentType });
  }

  @Get('versions/:versionId/glb')
  @UseFilters(PrivateImageErrorFilter)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ThrottlePerUser(GLBS_PER_MINUTE, 60_000)
  @ApiProduces('model/gltf-binary')
  @ApiOperation({
    summary:
      'The GLB of a rendered version, through the API, to the product\'s vendor only (for the compare view). Private, no-store, no ETag. ' +
      `${GATES}; 404 when the version is not a rendered version of the product's live run or the files are gone; 503 PHOTO_MODEL_FILE_UNAVAILABLE`,
  })
  @ApiOkResponse({ description: 'The version as binary glTF (at most 6 MiB)', content: { 'model/gltf-binary': { schema: { type: 'string', format: 'binary' } } } })
  async glb(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.photoModel.assertOpen(vendorId, 'read');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    const file = await this.photoModel.readFile({ vendorId, productId: product.id, versionId, file: 'glb' });
    if (file.contentType !== 'model/gltf-binary') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    sendPrivateModel(res, { data: file.data, contentType: file.contentType });
  }

  /** The guards of the photo-set routes: owned (a cross-tenant attempt is logged), not deleted, OBJECT (a SURFACE answers 400 as there). */
  private async ownedObjectProduct(vendorId: string, productId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    const product = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    if (product.kind === 'SURFACE') throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return product;
  }
}
