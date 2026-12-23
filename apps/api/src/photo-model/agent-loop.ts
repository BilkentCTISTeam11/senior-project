/**
 * OC-17 part A2 (spec §5): the steps of a DETAILED round, the script agent's tool-use loop in the API runner. It is the
 * method the feasibility run passed with (`docs/tasks/capture/oc17-f0/f0v3.py`), cut into steps that each survive the
 * loss of their process:
 *
 *   PREPARE       the live set, the slots and the size as a FAST round; the overview photos; the round's first message
 *                 (transcript seq 0); `work.roundStartedAt` is the claim's database time. Part A5: a revision round (the
 *                 vendor's one sentence) opens on the base version's program instead and goes straight to AGENT with the
 *                 base's tier and the REVISE caps; every build is compared with the base part by part (`revisionDrift`)
 *   CLASSIFY      the tier (part A3): one Haiku call (`capture-precheck`) on the overviews, the name, the category and the size;
 *                 a failure means MODERATE. The tier sets model, effort, caps and budget (`agent-tier.ts`)
 *   AGENT         one turn of the loop. When the conversation ends with a user message: ONE paid call
 *                 (`AiClient.converse`, `capture-build`), its answer appended verbatim and committed before any tool
 *                 runs. When it ends with the agent's tool uses: the tools. `zoom` runs here (a deterministic re-crop,
 *                 nothing stored); `build` writes its source and waits for the worker (AGENT_BUILD); `check` opens the
 *                 reviewer (AGENT_CHECK); `finish` goes to FINISH when the loop's checks pass, else it is told what fails
 *   AGENT_BUILD   back from `photo-model-sculpt`: the report and previews of exactly the build, wait and try the row
 *                 names (`work.lastBuild`), as the build's tool result; then AGENT
 *   AGENT_CHECK   the reviewer's own conversation (`capture-review`, its own zoom), yielding between its calls; its
 *                 answer is the check's tool result; then AGENT
 *   FINISH        the chosen build's GLB as forma made it (the union applied), the checks once more, `build.glb`, the
 *                 script and its source beside it, the version, and the existing render job; then the shared RENDER
 *
 * Rules that hold at every step:
 *  - A turn's tool results are written TOGETHER, when the turn is complete (every tool use answered exactly once, in one
 *    user message). Zoom results are re-cropped then, so a turn that also builds or checks keeps nothing half-done.
 *  - Before every paid call, in this order: the yield rule, the budget look-ahead, the set and the consent
 *    (`setStillHolds`), then `noteAgentCall` (round budget from the ledger, product cap, the count). Before every zoom:
 *    the set and the consent. When they end the run, nothing more is sent or cropped.
 *  - A transcript object is committed by a compare-and-set on `work.seq` and `work.transcriptSha` (`WorkGuard`). A write
 *    the row did not take ends the claim without another write; its object is an orphan nobody reads.
 *  - A claim yields after three paid calls or 120 s (spec §5.1), so FAST runs are never held up for long.
 *  - Nothing a model wrote is stored as it came except inside a transcript: `work`, the draft and the build report hold
 *    closed shapes only (the stores refuse a `score` key at any depth).
 *  - No prompt, answer, code or image is ever logged: the log holds numbers and codes.
 */
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import {
  parsePhotoModelSculptReport, PHOTO_MODEL_SCULPT_DEADLINE_SECONDS, PHOTO_MODEL_SCULPT_JOB, PHOTO_MODEL_WORKER_DEADLINE_SECONDS,
  type PhotoModelSculptJob, type PhotoModelSculptLanguage, type PhotoModelSculptReport,
} from '@keyif/jobs/photo-model';
import { missingPhotoSlots } from '@keyif/scene-schema';
import type { AiClient, CaptureCeilingsCrossed } from '../ai/ai.client';
import type { AiLease } from '../ai/ai-lease.service';
import { AiError, AiNotSentError, AiPrefixMismatchError, AiRequestInvalidError } from '../ai/ai.errors';
import { AI_CAPTURE_IMAGE_DATA_CHARS, AI_CONVERSE_LIMITS, type AiCaptureFeature, type AiConverseFeature, type AiConverseMessage, type AiConverseResult, type AiInputMessage, type AiToolDefinition } from '../ai/ai.types';
import type { ProductPhotoSet } from '../capture-evidence/product-photo-set.service';
import { ReviewObjectError, type StorageService } from '../storage/storage.service';
import {
  AGENT_MAX_COLOUR_REGIONS, AGENT_MAX_PARTS, AGENT_MAX_SWATCH_MATERIALS, AGENT_MAX_SWATCHES, AGENT_MAX_REGION_MATERIALS, colourRegionChecks, detailedCheckRows, driftChangedParts, driftFailures, driftText, driftWithinLimit, droppedColourRegionsOf, finishColourRegionsOf,
  finishInputFailures, geometryCheck, glbFacts, parseFinishInput, partBoxesFrom, partBoxesOf, revisionDrift, sameDeclaredSize, sameSize, scaleParts, sizeOfParts, type ColourRegionDropCode, type DriftBase,
  type DroppedColourRegion, type FinishColourRegion, type FinishEvidence, type FinishSwatch, type GeometryCheck, type GlbFacts, type RevisionDrift,
} from './agent-checks';
import {
  agentReviewCopy, coverageGap, coverageNeeds, dropOverallSizeDifferences, sameFloorParts, emptyGates, evidenceUnseen, evidenceZoomGaps, formaErrorClass, gateRefuses, gateStateOf, measureDeltas, parseMeasureInput, patternedWithoutSwatch, plainOf, responsesOf,
  closeUpPhotos, photoScales, unevenScales, printSwatchFault, reviewCount, reviewerAnswerGaps, seedTableText, smallSwatchRegions, stabilityCheck, swatchMinimums, symmetricOf, tableSymmetricParts, tableText, withCodeDifferences, withZooms, zoomLabelOf, type AgentGateName,
  type FormaErrorClass, type GateState, type MeasureTable, sameLoosely,
} from './agent-gates';
import { saidColours } from './colour-words';
import { symmetryDeltas } from './agent-symmetry';
import { pieceGroups, unitePieces } from './agent-pieces';
import { embeddingProbe, partMaterialClasses, type EmbeddedPart, type EmbeddingProbe } from './agent-embedding';
import { formChecks, formHeld, formLines, helperNotes, type FormHeld, type HelperNote, type PartForm } from './agent-form';
import { jointChecks, jointCounts, jointLabel, jointLine, jointLines, jointParts, jointResultsOf, jointsUnmet, type JointResult } from './agent-joints';
import { declaresForm } from './agent-shape';
import { partWidths, taperDeltas } from './agent-taper';
import { COLOUR_RELEASES_MAX, colourChangesText, colourDemandOf, colourReleasedText, partMaterials, colourDemandsOf, colourDemandsText, colourFailures, colourPins, colourReleaseOf, colourShiftFailures, glbMaterialColours, partColours, revisionColours, textureRequestMaterials, type ColourDemand, type ColourPin, type ColourRelease } from './agent-colour';
import { glbPartMeshes, partThicknesses, stretchAgainstTable, stretchInSource, thicknessDeltas, type PartThickness, type ThicknessDifference } from './agent-thickness';
import {
  AGENT_CLASSIFIER_EDGE, AGENT_CLASSIFIER_MAX_TOKENS, mayEscalate, reviewerTierOf, AGENT_CLASSIFIER_BOXES_SCHEMA, AGENT_CLASSIFIER_BOXES_SYSTEM, AGENT_CLASSIFIER_SCHEMA, AGENT_CLASSIFIER_SYSTEM, AGENT_DEFAULT_TIER, AGENT_TIERS, classificationOf, classifierAnswerOf, classifierBoxesAnswerOf,
  classifierMessage, classifierPhotos, classifierTimeoutMs, effectiveTier, escalationOf, escalationTrigger, geometryPrecisionWords, isAgentTierName, isPrecisionRevision, nearlyUsedBudget, precisionWordsOf,
  reviewDifferences, shortCallOf, tierFromClassifier, cutOffTier, AGENT_ESCALATED_TIER, AGENT_LEAN_REREVIEW_DIFFERENCES, AGENT_LEAN_REVIEWER_MODEL, buildFailureKind, leanAgentTier, leanReviewerTier, reviewStructural, reviewStructuralSc4f, sc4fLeanReviewerTier, closedReviewerTier, controlAgentTier, controlReviewerTier, type AgentClassification, type GeometryPrecisionWord, type AgentClassifierAnswer, type AgentEscalation, type AgentTier, type AgentTierName,
} from './agent-tier';
import type { AgentFinishError, AgentFinishInput, AgentFinishOutput, AgentFinishReport, AgentFinishSwatchReport } from './agent-finish';
import { buildPhaseSeed, conversationZooms, seedZooms } from './agent-lean';
import type { AgentFinishLibraryInput, LibraryMaterialRow } from './library-material';
import { directionOf } from './grain-direction';
import { ANSWER_MAX, answeredFamilies, isPrintName, isSeeThroughName, looksGlassy } from './material-families';
import { materialPicksOf, materialQuestions, PICK_ASK_AREA, PICK_ON_MASK_MIN, type MaterialPick, type MaterialPickInput, type MaterialPickOutput } from './material-pick';
import { COLOUR_REGION_MAX_SHARE, finishFromF2, laterFinishOf, SWATCH_F2_GUARDS, SWATCH_MAX_DELTA_L, type ColourRegionRefusal, type FinishVersion } from './swatch-tile';
import {
  AGENT_PRELUDE, AGENT_TOOL_NAMES, REVIEWER_MAX_TURNS_SC4C, agentOpeningText, agentSystemPrompt, checksNowText, agentTools, GATE_TEXT, mm, REVIEWER_SYSTEM, reviewerTools, reviewerTaskText, reviewResultText, revisionOpeningTexts, SC4B_TEXT, SC4C_COST_TEXT, SC4C_TEXT, SC4D_TEXT, SC4E_TEXT, SC4F_TEXT, SC4H_TEXT, SC5A_TEXT, SC5B_TEXT, TEXT, overviewScale, SC5F_TEXT, SC5G_TEXT,
} from './agent-prompts';
import {
  CALCULATOR_REFUSALS_MAX, isCalculation, isVerdict, newRunControl, PASS_ASKED_IMAGES, passDue, REVIEW_LOOK_AHEAD_TOKENS, REVIEW_OVER_BUDGET_MICRO_USD, REVIEW_OWED_OVER_MICRO_USD, reviewDue, reviewTurns, runControlOf, STUCK_TURNS_MAX, zoomRoom, type RunControl, type ZoomRoom,
} from './agent-run-control';
import { applyBuildEdits, programSent, type SentProgram } from './agent-build-edits';
import { renderOverlay, type OverlayCamera } from './agent-overlay';
import { twinRead } from './agent-twins';
import { buildReadings, compareAnswers, contradictedTopics, type Comparison } from './agent-readings';
import { answerText, parseReviewAnswers, questionSubject, REVIEW_CATALOGUE_VERSION, REVIEW_QUESTIONS, REVIEW_SYSTEM_SC5B, reviewQuestionsText, type ReviewAnswer, type ReviewQuestionId } from './review-questions';
import { reviewNamedParts, v1Check, V1_SEEN_MAX, type V1Entry, type V1Result } from './agent-v1';
import { glbTransparentParts, partVisibility } from './agent-visibility';
import { frontCameraOf, type FrontCamera } from './agent-marks';
import { photoFrameViewsOf } from './frame-photos';
import { cleanSentence } from './correction';
import type { CorrectionRow } from './round-store';
import { AGENT_OVERVIEW_EDGE, overviewFrameSuspect, overviewPhoto, parseZoomInput, sha256Hex, zoomImage, zoomScale, type PhotoSize } from './agent-tools';
import {
  classifierBoxesOf, cropsWorthSending, maskUsable, perceptionOf, type PerceptionClient, type PerceptionOff, type PerceptionPhoto, type PerceptionResult, type PerceptionWork,
} from './perception';
import type { PhotoMask } from './photo-mask';
import {
  decodeTranscript, encodeTranscript, imageCount, nextTranscript, pendingToolUses, pruneImages, resolveMessages, textOf, toolResultsComplete, TRANSCRIPT_VERSION, TRANSCRIPT_WORDS,
  withUserNote, type ImageRef, type ResolvedImage, type StoredMessage, type StoredResultPart, type StoredUserBlock, type ToolUse, type Transcript,
} from './agent-transcript';
import type { PhotoModelRowOutcome } from './photo-model.runner';
import type { PhotoModelProduct } from './photo-model.service';
import {
  detailedAiFailureEffect, mayAgentCall, notAnsweredByModel, PHOTO_MODEL_BUSY_RETRY_MS_SC4F, PHOTO_MODEL_DETAILED_MAX_CUT_OFFS_SC5G, PHOTO_MODEL_SCULPT_PAUSE_MS, PHOTO_MODEL_TRANSIENT_RETRY_MS, PHOTO_MODEL_VENDOR_BUDGET_CODE, workerDeadlineEffect, workerFailureEffect, type PhotoModelCaps, type PhotoModelStep,
} from './run-state';
import {
  PHOTO_MODEL_GRAIN_WORD_VERSIONS, PHOTO_MODEL_PERCEPTION_VERSIONS, PHOTO_MODEL_PHOTO_VIEW_VERSIONS, PHOTO_MODEL_RUN_CONTROL_VERSIONS, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC2, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4A, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4E, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4F, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5A, PHOTO_MODEL_CLOSED_REVIEW_VERSIONS, PHOTO_MODEL_TICK_MS, promptVersionAtLeast, selectsMaterials,
} from './runner-rules';
import { waitMsOf, waitNonce, type ClaimedRun, type PhotoModelRunStore, type PhotoModelVersionFull, type WorkGuard } from './run-store';
import {
  PHOTO_MODEL_GLB_MAX_BYTES, PHOTO_MODEL_MAX_CHECK, PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_RUN_ID, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, PHOTO_MODEL_SCULPT_MAX_BUILD,
  PHOTO_MODEL_TRANSCRIPT_MAX_SEQ, photoModelCheckTranscriptKey, photoModelPreviewFile, photoModelSculptOutputKey, photoModelSculptSourceKey, photoModelTranscriptKey,
  photoModelVersionScriptKey, type PhotoModelSculptAttempt, type PhotoModelTranscriptAfter,
} from './storage-keys';

// ------------------------------------------------------------------------------------------------------------- tiers

// Part A3: the tier table, the classifier and the escalation are `agent-tier.ts`.
export { AGENT_ESCALATED_TIER, AGENT_TIERS, type AgentTier, type AgentTierName } from './agent-tier';

/** Spec §5.1, the yield rule: a claim gives the row back after this many paid calls, or this long. */
export const AGENT_YIELD_CALLS = 3;
export const AGENT_YIELD_MS = 120_000;
/** A claim of a DETAILED run that has walked this many steps yields at its next call or tools (the runner's own bound is 10, and is a failure). */
export const AGENT_YIELD_HOPS = 8;
/** F0: the reviewer makes at most 8 calls. */
export const AGENT_REVIEW_MAX_CALLS = 8;
/**
 * OC-29 C (`sc-4c`): the reviewer makes at most 4 calls (paid run b608402b's second review took 6, one or two zooms each). Its
 * task says so and asks for the zooms together; the results before its last call say it is the last.
 */
export const AGENT_REVIEW_MAX_CALLS_SC4C = REVIEWER_MAX_TURNS_SC4C;
/** An answer without a tool use is told to go on; the second in a row ends the loop (spec §5.1). */
export const AGENT_MAX_NO_TOOL_TURNS = 2;
/** With this many calls left the agent is told to finish (spec §5.5, E4). */
export const AGENT_FINISH_NOW_CALLS = 3;
/** OC-30 step 0 (`sc-4f`, S0.2.1): calls the model never answered that a round retries (their counts given back) before it finishes or fails. */
export const AGENT_NOT_ANSWERED_MAX = 30;
export const AGENT_MAX_ZOOMS_PER_TURN = 12;
/** Spec §5.2 "Pruning", from the previous call's usage (the runner never sees the count step), and the two request limits that bind first. */
export const AGENT_PRUNE_ABOVE_TOKENS = 90_000;
export const AGENT_PRUNE_TO_TOKENS = 70_000;
export const AGENT_PRUNE_ABOVE_IMAGES = AI_CONVERSE_LIMITS.maxImages - 8;
export const AGENT_PRUNE_TO_IMAGES = AI_CONVERSE_LIMITS.maxImages - 20;
export const AGENT_PRUNE_ABOVE_IMAGE_CHARS = AI_CAPTURE_IMAGE_DATA_CHARS - 1_048_576;
/** What one pruned image is taken to free (a 768 px preview is about 800 tokens, a zoom up to about 1 600). */
const PRUNED_IMAGE_TOKENS = 1_000;
/**
 * OC-29 A1 (`sc-4c`): the agent never prunes (an edit of an earlier turn invalidates every later thinking block and re-writes
 * the cache from there; paid run 5e548f91 paid 0.28 USD for one). Its calls may count up to the client's ceiling (the models'
 * context is 1M; the bound is the look-ahead's, `AI_CONVERSE_LIMITS.maxPromptTokensCeiling`). Once a round, a prompt this large
 * or a conversation with this many images (a turn adds at most 12 zooms and 3 previews) gets the "conversation nearly full"
 * line; a request over a limit is never sent and the round finishes with its last passing build.
 */
export const AGENT_SC4C_MAX_PROMPT_TOKENS = AI_CONVERSE_LIMITS.maxPromptTokensCeiling;
export const AGENT_SC4C_FULL_TOKENS = 150_000;
export const AGENT_SC4C_FULL_IMAGES = AI_CONVERSE_LIMITS.maxImages - 16;
/**
 * OC-29 A1: the image data (base64 characters) of the last request at which the line is given: one more turn of 12 zooms
 * (about 210k characters each, measured on the armchair pack) and 3 previews (sc-3's measured 58-100k) still fits under the
 * limit (`AGENT_PRUNE_ABOVE_IMAGE_CHARS`).
 */
export const AGENT_SC4C_FULL_IMAGE_CHARS = AGENT_PRUNE_ABOVE_IMAGE_CHARS - 3_670_016;
/** OC-36: the opening images the limits above were made for (5 photos and 3 crops). */
const AGENT_OPENING_IMAGES = 8;
export interface AgentImageLimits { extra: number; maxImages: number; fullImages: number; maxChars: number; fullChars: number }
const USUAL_IMAGE_LIMITS: AgentImageLimits = { extra: 0, maxImages: AI_CONVERSE_LIMITS.maxImages, fullImages: AGENT_SC4C_FULL_IMAGES, maxChars: AGENT_PRUNE_ABOVE_IMAGE_CHARS, fullChars: AGENT_SC4C_FULL_IMAGE_CHARS };
/**
 * OC-36 (`sc-5g`): the photos a round opens with are in every request, so a product with 9 photos had 4 images less for its
 * work than one with 5, and its round ended between the review and the rebuild. The image limits count on top of the
 * opening images over `AGENT_OPENING_IMAGES`. Read from the stored first message, so every step of a round answers the same.
 */
export function roundImageLimits(version: string, messages: readonly StoredMessage[]): AgentImageLimits {
  if (!PHOTO_MODEL_RUN_CONTROL_VERSIONS.includes(version)) return USUAL_IMAGE_LIMITS;
  const extra = Math.min(AI_CONVERSE_LIMITS.maxImagesCeiling - AI_CONVERSE_LIMITS.maxImages, Math.max(0, imageCount(messages.slice(0, 1)) - AGENT_OPENING_IMAGES));
  const maxChars = AI_CONVERSE_LIMITS.maxImageDataCharsCeiling - 1_048_576;
  return {
    extra, maxImages: AI_CONVERSE_LIMITS.maxImages + extra, fullImages: AGENT_SC4C_FULL_IMAGES + extra,
    maxChars, fullChars: maxChars - (AGENT_PRUNE_ABOVE_IMAGE_CHARS - AGENT_SC4C_FULL_IMAGE_CHARS),
  };
}
const BUILD_CODE_MAX_BYTES: Record<PhotoModelSculptLanguage, number> = { python: PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['source.py'], forma: PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['script.forma'] };
const RESULT_TEXT_MAX = 20_000;
const REVIEW_TEXT_MAX = 8_000;

// -------------------------------------------------------------------------------------------------------- the round's state

interface CallEntry {
  role: 'agent' | 'reviewer';
  model: string;
  effort: string;
  in: number;
  out: number;
  cacheRead: number;
  cacheWrite: number;
  ms: number;
  tools: string[];
}
interface BuildEntry {
  build: number;
  tries: number;
  language: PhotoModelSculptLanguage;
  status: string;
  parts: number;
  tris: number;
  union: string;
  ms: number;
  /** The loop's own checks on this build (`geometryCheck`). */
  passed: boolean;
  deltas: { widthMm: number; depthMm: number; heightMm: number } | null;
  /** OC-20 C10 (`sc-3`): a failed build's forma error, as a closed class. */
  errorClass?: FormaErrorClass;
  /** OC-20 C8 (`sc-3`): how many of the reviewer's points the build said it applied or rejected (counts only). */
  responses?: { apply: number; reject: number };
  /**
   * OC-27 `sc-4b`: the embedding probe on this build (admin-only: the version's `buildReport.builds`, never the worker's
   * report): whether it could measure (a rigid and a soft part by their materials) and the rigid parts inside soft ones.
   */
  embedded?: { checked: boolean; parts: EmbeddedPart[] };
  /** OC-27 `sc-4b`: the `build` tool use this build ran, so a pruned conversation can stub its source (`pruneBuildSources`). */
  toolUseId?: string;
  /**
   * OC-27 `sc-4c`: each row declared curved or soft as read on this build (`agent-form.ts`: axis, crown, edge radii, the
   * flat-area share; admin-only, like `embedded`). Lines only: never part of `passed`.
   */
  forms?: PartForm[];
  /**
   * OC-27 §5.0g (`sc-4d`): the table's joints read on this build (`agent-joints.ts`; admin-only, like `forms`). The ones not
   * met that finish does not refuse are JOINT_UNMET: the reviewer is asked about them and the API log names them.
   */
  joints?: JointResult[];
  /** OC-30 step 4 (`sc-5a`): the code-only checks V1 on this build (names and counts; admin-only, lines only). */
  v1?: V1Entry;
  /** OC-30 step 5 (`sc-5b`): this build against the review's answers (question ids and counts; admin-only, lines only). */
  reading?: ReadingEntry;
  /** OC-33 (`sc-5g`): the program printed no model (`isCalculation`): no build and no failure of one (gates, escalation). */
  calculation?: true;
}
interface ReadingEntry { agree: number; contradict: ReviewQuestionId[]; unread: number; cannotTell: number }
interface CheckState {
  j: number;
  seq: number;
  transcriptSha: string;
  after: PhotoModelTranscriptAfter;
  /** The agent's `check` tool use this conversation answers. */
  toolUseId: string;
  calls: number;
  /** Part A5 review (2): in a revision, the parts the checked build changed against the base on purpose; differences named for them do not escalate. */
  onPurpose?: string[];
  /** OC-20 C7.2 (`sc-3`): the checked build's part names (the reviewer answers for each), and whether it was asked once more. */
  parts?: string[];
  asked?: boolean;
  /** OC-21 A3 (`sc-3`): the thickness differences the code found on the checked build; they join the reviewer's differences. OC-23: and its taper differences. */
  code?: ThicknessDifference[];
  /**
   * OC-29 decision 2 (lean): this conversation is the Opus review after a Sonnet review that listed many differences (or could
   * not answer); `from` is the Sonnet review's last transcript, whose answer stands when the Opus review cannot give one.
   */
  rereview?: { from: { seq: number; transcriptSha: string; after: PhotoModelTranscriptAfter } };
  /**
   * OC-27 §5.0i (`sc-4f`): this conversation's call cap, reserved at its start from the round's calls left (`reviewCapOf`);
   * every bound that read the constant reads it. Absent: the version's constant.
   */
  maxCalls?: number;
  /** OC-33 (`sc-5g`): the review's one repair is used (a call cut off, empty or lost, or an answer that was no verdict). Saved before it is sent. */
  again?: true;
}
interface FinishState {
  build: PhotoModelSculptAttempt;
  swatches: FinishSwatch[];
  evidence: FinishEvidence[];
  summary: string;
  /** Why the loop was ended for the agent (a budget, the call cap, a failure), null when the agent finished itself. */
  forced: string | null;
  /** Part A5: the parts the agent named as changed (a revision's own finish only). */
  changed?: string[];
  /** OC-27 `sc-4a`: the colour regions the agent gave (a forced finish of a revision: the base's). Absent: none. */
  colourRegions?: FinishColourRegion[];
  /** OC-27 `sc-4a`: the agent's colour regions left out before FINISH (`colourRegionChecks`), with why. Absent: none. */
  droppedRegions?: DroppedColourRegion[];
  /** OC-30 step 2: the library material of each material, picked at the finish call; FINISH only applies them. Absent: FINISH picks. */
  picks?: MaterialPick[];
}
/** OC-30 step 2: what the agent last said about the materials (`plain`'s answers and its regions), kept for a finish it does not make itself. */
interface MaterialInput { regions: FinishColourRegion[]; answers: Record<string, string> }

/**
 * Part A5: what a revision round keeps of its base, frozen at PREPARE. Ids, numbers and closed shapes only: the vendor's
 * sentence is in the transcript (it is sent), never in `work`.
 */
interface RevisionWork {
  baseVersionId: string;
  baseN: number;
  /** The sentence's author, whose consent is asked before every call (the sentence rides in every agent call). */
  authorId: string;
  /** The drift check's baseline (`revisionDrift`). */
  drift: DriftBase;
  /** The base version's swatches: a forced finish keeps them (a refused one keeps the flat colour, as at any finish). */
  swatches: FinishSwatch[];
  /** OC-27 `sc-4a`: the base version's colour regions; a forced finish keeps them with its swatches. Absent: none. */
  colourRegions?: FinishColourRegion[];
  /** OC-30 step 2: the base version's picks: a revision keeps its materials unless the request is about them. Absent: none. */
  picks?: MaterialPick[];
  /**
   * OC-21c (`sc-3`): the materials a revision holds to the swatch size rule at the finish call (`revisionHeldMaterials`): the
   * sentence asks about their texture, or the base's swatch of them was too small. Absent: none (the base's swatches stand).
   */
  held?: string[];
  /**
   * OC-22 (`sc-3`): the precision words of the sentence (closed keys, `geometryPrecisionWords`): the round runs on Opus high
   * (`effectiveTier`) and never escalates. Absent: an ordinary revision.
   */
  precision?: GeometryPrecisionWord[];
  /** OC-22 (`sc-3`): the base version's mirrored parts (its `buildReport.symmetric`, less any its own check found not mirrored): held to the mirror check. */
  symmetric?: string[];
}

/** `work` of a DETAILED round. Never leaves the runner. */
export interface DetailedWork {
  engine: 'DETAILED';
  photoPlan: { photos: number[]; edge: number; shas: string[] };
  /** The PREPARE claim's time on the database's clock: the start of the round's ledger sum. */
  roundStartedAt: string;
  /**
   * The product's declared size in metres, as PREPARE read it. Every check and FINISH hold the model to this size, not to the
   * product's size now: the product form does not refuse a size edit while a run is live, and the agent was told this one.
   */
  size: { width: number; depth: number; height: number };
  /** The classified tier (part A3); the calls run at `effectiveTier(work)`, which is the escalated one after an escalation. */
  tier: AgentTierName | null;
  /** How the tier was chosen: closed values only (never the classifier's reason). */
  classification?: AgentClassification;
  /** The round's one escalation (a MODERATE round to Opus high), when it happened. */
  escalation?: AgentEscalation;
  /** The "budget nearly used" line was given (once per round). */
  budgetWarned?: boolean;
  /**
   * OC-31: an earlier turn of the round's conversation is not what the model saw (a planned prune of a version before `sc-4c`, or
   * a prefix check that refused a call, `dropThinking`): every later call of the round lets the provider drop the thinking it
   * invalidated.
   */
  dropThinking?: true;
  /** OC-29 A1 (`sc-4c`): the "conversation nearly full" line was given (once per round). */
  contextWarned?: true;
  /**
   * OC-27 §5.0i (`sc-4f`): a check asked for with too few calls left for a review and a rebuild was waived: the round's call cap
   * then. `finish` no longer needs a check while the cap is the same (an escalation that raises it clears the waiver).
   */
  reviewWaived?: number;
  seq: number;
  transcriptSha: string;
  after: PhotoModelTranscriptAfter;
  builds: number;
  /** Written by the store with the wait itself (`waitForWorker`, `enqueueAgain`). */
  lastBuild?: { build: number; tries: number; waitMs: number };
  pendingBuild?: { toolUseId: string; language: PhotoModelSculptLanguage; responses?: { apply: number; reject: number }; calculation?: true };
  /** The newest build that gave a model, and the newest that also passed the loop's checks. */
  lastBuilt: (PhotoModelSculptAttempt & { language: PhotoModelSculptLanguage }) | null;
  lastPassing: (PhotoModelSculptAttempt & { language: PhotoModelSculptLanguage }) | null;
  checksUsed: number;
  check?: CheckState;
  finish?: FinishState;
  /** Set where a finish is decided outside AGENT (a build's or the reviewer's step): AGENT then goes to FINISH. */
  forceFinish?: string;
  /**
   * The texture fixes (§17): one entry per time a material's swatches were refused at the finish call (its name, or `frame:<name>` once for the coordinate frame), at most
   * `SWATCH_MAX_REFUSALS` per material; after that they go to FINISH, which leaves the flat colour if they fail.
   */
  swatchWarned?: string[];
  /** OC-20 (`sc-3`): the mandatory steps' state (`agent-gates.ts`): the zoom log, the measurement table, the checked build, the counts. */
  gates?: GateState;
  /** OC-21 B (`sc-3`): the exact colours read from the vendor's words at PREPARE (`colourDemandsOf`); held at finish and set at FINISH. */
  colours?: ColourDemand[];
  /**
   * OC-25 (`sc-3`, revisions): the parts whose earlier exact colour a revision sentence released (lighter, darker, another
   * colour or finish): earlier revisions' releases and this round's (`baseN` the round's base). Their demands are not in
   * `colours`, so neither the gate nor FINISH holds them; this round's are held to differ instead (`colourShiftFailures`).
   */
  colourReleases?: ColourRelease[];
  noToolTurns: number;
  cutOffs: number;
  transients: number;
  /** The previous agent call's prompt size, for the pruning rule. */
  promptTokens: number;
  /** OC-29 A1 (`sc-4c`): the previous agent request's image data (base64 characters), for the "conversation nearly full" line. */
  imageChars?: number;
  calls: CallEntry[];
  buildLog: BuildEntry[];
  /** Part A5: set in a revision round (origin CORRECTION): the round edits the base version's program. */
  revision?: RevisionWork;
  /**
   * OC-27 step 1: the round's finish version, fixed at PREPARE (`PHOTO_MODEL_FINISH_VERSION` for a first round, the base
   * version's `buildReport.finish.version` for a revision). Absent: `f1`. Both finish calls (the build loop's swatch guards
   * and FINISH) use it, so they never disagree.
   */
  finishVersion?: 'f2' | 'f3' | 'f4';
  /** OC-30 step 2: the library release this round picks materials from, set only when it selects materials (`selectsMaterials`) and the release has rows. */
  library?: string;
  /** OC-30 step 2: the agent's last regions and answers about materials (see `MaterialInput`). */
  materialInput?: MaterialInput;
  /** OC-30 step 6 (`sc-5f`): the product's boxes and what their masks said. Absent: the round asked for none. */
  perception?: PerceptionWork;
  /** OC-27 D1: the round's COMPLEX calls may write 20 000 tokens in 300 s (`PHOTO_MODEL_COMPLEX_LONG_CALLS` at PREPARE). Absent: off. */
  longCalls?: true;
  /** OC-30 step 0 (owner D9): the round's first build is refused once without a front camera (`PHOTO_MODEL_MARKS_GATE` at PREPARE, `sc-4f`). Absent: off. */
  marksGate?: true;
  /**
   * OC-30 step 0 (`sc-4f`, S0.2.1): calls of this round the model never answered (`notAnswered`); their counts were given back,
   * so this bounds the retries (`AGENT_NOT_ANSWERED_MAX`). Absent: none.
   */
  notAnswered?: number;
  /** OC-30 step 0 (`sc-4f`, S0.4): the round's review is a lean one (Sonnet for SIMPLE and MODERATE, `PHOTO_MODEL_COST_MODE=lean` at PREPARE). Absent: the tier's reviewer. */
  leanReview?: true;
  /**
   * OC-29 D and E: the round runs under the lean cost rules (`PHOTO_MODEL_COST_MODE=lean` at PREPARE, `sc-4c` only;
   * `leanRules`). Absent: the standard rules, byte for byte.
   */
  lean?: true;
  /**
   * OC-29 E (lean, COMPLEX first rounds): the round's builds run in a new conversation (the agent transcript's newer seqs, on
   * Sonnet until an escalation); `from` is where the Opus conversation that measured ended, which a failed handoff returns to,
   * with its last prompt (`promptTokens`, for the look-ahead when it is taken up again).
   */
  buildPhase?: { from: { seq: number; transcriptSha: string; after: PhotoModelTranscriptAfter; promptTokens?: number } };
  /** OC-29 E (lean): the handoff is not made in this round (it failed, or was undone). */
  buildPhaseOff?: true;
  /** OC-33 (`sc-5g`): the round's run control (`agent-run-control.ts`). Absent: every other version. */
  control?: RunControl;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const int = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const SHA = /^[0-9a-f]{64}$/;
const TOOL_USE_ID = /^[0-9A-Za-z_]{1,64}$/;
const isLanguage = (value: unknown): value is PhotoModelSculptLanguage => value === 'python' || value === 'forma';

function afterOf(value: unknown): PhotoModelTranscriptAfter | null {
  if (!isRecord(value)) return null;
  if (typeof value.callId === 'string' && PHOTO_MODEL_RUN_ID.test(value.callId)) return { callId: value.callId };
  if (typeof value.toolUseId === 'string' && TOOL_USE_ID.test(value.toolUseId) && typeof value.writer === 'string' && PHOTO_MODEL_RUN_ID.test(value.writer)) {
    return { toolUseId: value.toolUseId, writer: value.writer };
  }
  return null;
}
function attemptOf(value: unknown): (PhotoModelSculptAttempt & { language: PhotoModelSculptLanguage }) | null {
  if (!isRecord(value) || !int(value.build, 1, PHOTO_MODEL_SCULPT_MAX_BUILD) || typeof value.wait !== 'string' || waitMsOf(value.wait) === null || !int(value.tries, 1, 2) || !isLanguage(value.language)) return null;
  return { build: value.build, wait: value.wait, tries: value.tries, language: value.language };
}

/** The row's `work` as a DETAILED round's state, or null when it is not one (the round then fails as INTERNAL: it never guesses). */
export function detailedWorkOf(value: unknown): DetailedWork | null {
  if (!isRecord(value) || value.engine !== 'DETAILED' || !isRecord(value.photoPlan)) return null;
  const { photos, edge, shas } = value.photoPlan;
  if (!Array.isArray(photos) || photos.length < 1 || !photos.every((photo) => int(photo, 0, 63)) || !int(edge, 1, 4096)) return null;
  if (!Array.isArray(shas) || shas.length !== photos.length || !shas.every((sha) => typeof sha === 'string' && SHA.test(sha))) return null;
  const after = afterOf(value.after);
  if (typeof value.roundStartedAt !== 'string' || Number.isNaN(Date.parse(value.roundStartedAt)) || !int(value.seq, 0, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ) || typeof value.transcriptSha !== 'string'
    || !SHA.test(value.transcriptSha) || !after) return null;
  const tier = value.tier === null || value.tier === undefined ? null : isAgentTierName(value.tier) ? value.tier : undefined;
  if (tier === undefined) return null;
  // A row that names an escalation that does not read is not guessed at: dropped, it could escalate twice.
  const escalation = value.escalation === undefined || value.escalation === null ? null : escalationOf(value.escalation);
  if (escalation === null && value.escalation !== undefined && value.escalation !== null) return null;
  const size = isRecord(value.size) ? sizeOf(value.size) : null;
  if (!size) return null;
  const work: DetailedWork = {
    engine: 'DETAILED', photoPlan: { photos: photos as number[], edge, shas: shas as string[] }, roundStartedAt: value.roundStartedAt, size, tier, seq: value.seq, transcriptSha: value.transcriptSha, after,
    builds: int(value.builds, 0, PHOTO_MODEL_SCULPT_MAX_BUILD) ? value.builds : 0,
    lastBuilt: attemptOf(value.lastBuilt), lastPassing: attemptOf(value.lastPassing),
    checksUsed: int(value.checksUsed, 0, PHOTO_MODEL_MAX_CHECK) ? value.checksUsed : 0,
    noToolTurns: int(value.noToolTurns, 0, 9) ? value.noToolTurns : 0, cutOffs: int(value.cutOffs, 0, 9) ? value.cutOffs : 0, transients: int(value.transients, 0, 9) ? value.transients : 0,
    promptTokens: int(value.promptTokens, 0, 10_000_000) ? value.promptTokens : 0,
    ...(int(value.imageChars, 0, 1_000_000_000) ? { imageChars: value.imageChars } : {}),
    calls: Array.isArray(value.calls) ? (value.calls.filter(isRecord) as unknown as CallEntry[]) : [],
    buildLog: Array.isArray(value.buildLog) ? (value.buildLog.filter(isRecord) as unknown as BuildEntry[]) : [],
  };
  if (isRecord(value.lastBuild) && int(value.lastBuild.build, 1, PHOTO_MODEL_SCULPT_MAX_BUILD) && int(value.lastBuild.tries, 1, 2) && typeof value.lastBuild.waitMs === 'number'
    && Number.isSafeInteger(value.lastBuild.waitMs) && value.lastBuild.waitMs > 0) {
    work.lastBuild = { build: value.lastBuild.build, tries: value.lastBuild.tries, waitMs: value.lastBuild.waitMs };
  }
  if (isRecord(value.pendingBuild) && typeof value.pendingBuild.toolUseId === 'string' && TOOL_USE_ID.test(value.pendingBuild.toolUseId) && isLanguage(value.pendingBuild.language)) {
    work.pendingBuild = { toolUseId: value.pendingBuild.toolUseId, language: value.pendingBuild.language };
    const responses = value.pendingBuild.responses;
    if (isRecord(responses) && int(responses.apply, 0, 64) && int(responses.reject, 0, 64)) work.pendingBuild.responses = { apply: responses.apply, reject: responses.reject };
    if (value.pendingBuild.calculation === true) work.pendingBuild.calculation = true;
  }
  if (isRecord(value.check)) {
    const checkAfter = afterOf(value.check.after);
    if (!int(value.check.j, 1, PHOTO_MODEL_MAX_CHECK) || !int(value.check.seq, 0, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ) || typeof value.check.transcriptSha !== 'string' || !SHA.test(value.check.transcriptSha)
      || !checkAfter || typeof value.check.toolUseId !== 'string' || !TOOL_USE_ID.test(value.check.toolUseId)) return null;
    work.check = { j: value.check.j, seq: value.check.seq, transcriptSha: value.check.transcriptSha, after: checkAfter, toolUseId: value.check.toolUseId, calls: int(value.check.calls, 0, 64) ? value.check.calls : 0 };
    if (Array.isArray(value.check.onPurpose)) work.check.onPurpose = value.check.onPurpose.filter((name): name is string => typeof name === 'string').slice(0, 128);
    if (Array.isArray(value.check.parts)) work.check.parts = value.check.parts.filter((name): name is string => typeof name === 'string' && name.length <= 64).slice(0, AGENT_MAX_PARTS);
    if (value.check.asked === true) work.check.asked = true;
    if (value.check.again === true) work.check.again = true;
    if (int(value.check.maxCalls, 1, 64)) work.check.maxCalls = value.check.maxCalls;
    if (isRecord(value.check.rereview) && isRecord(value.check.rereview.from)) {
      const from = value.check.rereview.from;
      const fromAfter = afterOf(from.after);
      // An Opus review whose Sonnet review does not read keeps going without it (its own answer, or none, decides).
      if (fromAfter && int(from.seq, 0, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ) && typeof from.transcriptSha === 'string' && SHA.test(from.transcriptSha)) {
        work.check.rereview = { from: { seq: from.seq, transcriptSha: from.transcriptSha, after: fromAfter } };
      }
    }
    if (Array.isArray(value.check.code)) {
      work.check.code = value.check.code.flatMap((raw) => (isRecord(raw) && typeof raw.part === 'string' && raw.part.length <= 64 && typeof raw.model === 'string' && raw.model.length <= 200
        && typeof raw.fix === 'string' && raw.fix.length <= 200 ? [{ part: raw.part, model: raw.model, fix: raw.fix }] : [])).slice(0, 8);
    }
  }
  if (isRecord(value.finish)) {
    const build = attemptOf({ ...(isRecord(value.finish.build) ? value.finish.build : {}), language: 'forma' });
    if (!build) return null;
    work.finish = {
      build: { build: build.build, wait: build.wait, tries: build.tries },
      swatches: Array.isArray(value.finish.swatches) ? (value.finish.swatches.filter(isRecord) as unknown as FinishSwatch[]) : [],
      evidence: Array.isArray(value.finish.evidence) ? (value.finish.evidence.filter(isRecord) as unknown as FinishEvidence[]) : [],
      summary: typeof value.finish.summary === 'string' ? value.finish.summary : '',
      forced: typeof value.finish.forced === 'string' ? value.finish.forced : null,
      ...(Array.isArray(value.finish.changed) ? { changed: value.finish.changed.filter((name): name is string => typeof name === 'string').slice(0, 128) } : {}),
      ...(Array.isArray(value.finish.colourRegions) ? { colourRegions: finishColourRegionsOf(value.finish.colourRegions) } : {}),
    };
    const dropped = droppedColourRegionsOf(value.finish.droppedRegions);
    if (dropped.length > 0) work.finish.droppedRegions = dropped;
    if (Array.isArray(value.finish.picks)) work.finish.picks = materialPicksOf(value.finish.picks);
  }
  if (typeof value.library === 'string' && /^[a-z0-9][a-z0-9.-]{0,31}$/.test(value.library)) work.library = value.library;
  if (isRecord(value.materialInput)) {
    const answers = isRecord(value.materialInput.answers) ? Object.fromEntries(Object.entries(value.materialInput.answers).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length <= ANSWER_MAX).slice(0, 16)) : {};
    work.materialInput = { regions: finishColourRegionsOf(value.materialInput.regions), answers };
  }
  const perception = perceptionOf(value.perception);
  if (perception) work.perception = perception;
  if (typeof value.forceFinish === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value.forceFinish)) work.forceFinish = value.forceFinish;
  if (Array.isArray(value.swatchWarned)) work.swatchWarned = value.swatchWarned.filter((key): key is string => typeof key === 'string' && key.length <= 80).slice(-SWATCH_WARNED_MAX);
  const classification = classificationOf(value.classification);
  if (classification) work.classification = classification;
  if (escalation) work.escalation = escalation;
  if (value.budgetWarned === true) work.budgetWarned = true;
  if (int(value.reviewWaived, 1, 1000)) work.reviewWaived = value.reviewWaived;
  if (value.contextWarned === true) work.contextWarned = true;
  if (value.dropThinking === true) work.dropThinking = true;
  // OC-20: a `gates` that does not read starts over (the gates are bounded; an empty state only lets them refuse again within their bounds).
  if (value.gates !== undefined && value.gates !== null) work.gates = gateStateOf(value.gates);
  if (Array.isArray(value.colours)) {
    const colours = value.colours.map(colourDemandOf).filter((demand): demand is ColourDemand => demand !== null).slice(0, 4);
    if (colours.length > 0) work.colours = colours;
  }
  if (Array.isArray(value.colourReleases)) {
    const releases = value.colourReleases.map(colourReleaseOf).filter((release): release is ColourRelease => release !== null).slice(0, COLOUR_RELEASES_MAX);
    if (releases.length > 0) work.colourReleases = releases;
  }
  if (laterFinishOf(value.finishVersion)) work.finishVersion = laterFinishOf(value.finishVersion)!;
  if (value.longCalls === true) work.longCalls = true;
  if (value.marksGate === true) work.marksGate = true;
  if (int(value.notAnswered, 1, 1000)) work.notAnswered = value.notAnswered;
  if (value.leanReview === true) work.leanReview = true;
  if (value.lean === true) work.lean = true;
  if (value.buildPhaseOff === true) work.buildPhaseOff = true;
  if (value.control !== undefined) work.control = runControlOf(value.control);
  if (isRecord(value.buildPhase)) {
    // A build phase whose Opus conversation does not read is not guessed at: dropped, a failed handoff could not go back.
    const from = isRecord(value.buildPhase.from) ? value.buildPhase.from : null;
    const fromAfter = from ? afterOf(from.after) : null;
    if (!from || !fromAfter || !int(from.seq, 0, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ) || typeof from.transcriptSha !== 'string' || !SHA.test(from.transcriptSha)) return null;
    work.buildPhase = { from: { seq: from.seq, transcriptSha: from.transcriptSha, after: fromAfter, ...(int(from.promptTokens, 0, 2_000_000) ? { promptTokens: from.promptTokens } : {}) } };
  }
  if (value.revision !== undefined && value.revision !== null) {
    // A revision round whose base does not read is not guessed at: run as a first round, it would drop the drift check.
    const revision = revisionWorkOf(value.revision);
    if (!revision) return null;
    work.revision = revision;
  }
  return work;
}

/** OC-22: a stored list of part names (the report's NAME pattern), at most 16. */
const partNamesOf = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((name): name is string => typeof name === 'string' && /^[\x20-\x7e]{1,64}$/.test(name)))].slice(0, 16) : []);

function revisionWorkOf(value: unknown): RevisionWork | null {
  if (!isRecord(value) || typeof value.baseVersionId !== 'string' || !PHOTO_MODEL_RUN_ID.test(value.baseVersionId) || !int(value.baseN, 1, 10_000)
    || typeof value.authorId !== 'string' || value.authorId.length < 1 || value.authorId.length > 64 || !isRecord(value.drift)) return null;
  const { drift } = value;
  const countOnly = drift.countOnly === null || drift.countOnly === undefined ? null : drift.countOnly === 'BASE_UNRECORDED' ? drift.countOnly : undefined;
  if (countOnly === undefined || !int(drift.count, 0, AGENT_MAX_PARTS)) return null;
  const parts = drift.parts === null ? null : partBoxesFrom(drift.parts);
  if ((parts === null) !== (countOnly !== null)) return null;
  const swatches = Array.isArray(value.swatches) ? (value.swatches.filter(isRecord) as unknown as FinishSwatch[]).slice(0, AGENT_MAX_SWATCHES) : [];
  const colourRegions = finishColourRegionsOf(value.colourRegions);
  const held = Array.isArray(value.held) ? value.held.filter((name): name is string => typeof name === 'string' && name.length >= 1 && name.length <= 64).slice(0, AGENT_MAX_PARTS) : [];
  const precision = precisionWordsOf(value.precision);
  const symmetric = partNamesOf(value.symmetric);
  const picks = materialPicksOf(value.picks);
  return {
    baseVersionId: value.baseVersionId, baseN: value.baseN, authorId: value.authorId, drift: { parts, count: drift.count, countOnly, ...(drift.scaled === true ? { scaled: true } : {}) }, swatches,
    ...(held.length > 0 ? { held } : {}), ...(precision.length > 0 ? { precision } : {}), ...(symmetric.length > 0 ? { symmetric } : {}),
    ...(colourRegions.length > 0 ? { colourRegions } : {}), ...(picks.length > 0 ? { picks } : {}),
  };
}

// --------------------------------------------------------------------------------------------------- the runner's side

/** What a claim of a DETAILED run keeps in memory: its clock and counts for the yield rule, and the images it has made. */
export interface AgentClaimState {
  startedAt: number;
  paidCalls: number;
  hops: number;
  /** The nonce of this claim's transcript objects after tool results. */
  writer: string;
  images: Map<string, ResolvedImage>;
  frames?: Buffer[];
  /** OC-30 step 6: the masks this claim made, by photo. Dropped with the claim, never stored. */
  masks?: Map<number, PhotoMask>;
}
/** The part of the runner's claim the loop reads. */
export interface AgentClaim {
  set: ProductPhotoSet;
  product: PhotoModelProduct;
  roundVersionId: string | null;
  agent?: AgentClaimState;
  /** Part A5: the version a revision round starts from (`round.baseVersionId`), read by the runner's guard. */
  base?: PhotoModelVersionFull;
}

/** The build job goes onto the sculpt queue (`PHOTO_MODEL_SCULPT_QUEUE`); a refused enqueue throws. */
export interface PhotoModelSculptJobs {
  enqueue(job: PhotoModelSculptJob): Promise<void>;
}
export const PHOTO_MODEL_SCULPT_JOBS = Symbol('PHOTO_MODEL_SCULPT_JOBS');

type Next = { next: ClaimedRun };
export type AgentStepResult = PhotoModelRowOutcome | Next;

/** What the loop needs of the runner: its collaborators, and its own ways of ending, holding and re-checking a run. */
export interface AgentHost<C extends AgentClaim> {
  store: PhotoModelRunStore;
  ai: AiClient;
  storage: StorageService;
  sculptJobs: PhotoModelSculptJobs;
  log: Pick<Logger, 'log' | 'warn' | 'error'>;
  signal: AbortSignal;
  stopped(): boolean;
  caps(): PhotoModelCaps;
  /** The forma language reference (`PhotoModelService.formaSpec`); null when this deployment has none. */
  formaSpec(): string | null;
  fail(run: ClaimedRun, code: string, pauseMs?: number): Promise<PhotoModelRowOutcome>;
  retryOrFail(run: ClaimedRun, code: string): Promise<PhotoModelRowOutcome>;
  shutdown(run: ClaimedRun): Promise<PhotoModelRowOutcome>;
  setStillHolds(run: ClaimedRun, claim: C): Promise<PhotoModelRowOutcome | null>;
  frames(run: ClaimedRun, claim: C): Promise<Buffer[] | PhotoModelRowOutcome>;
  enqueueRender(versionId: string): Promise<void>;
  afterRender(run: ClaimedRun, claim: C): Promise<AgentStepResult>;
  pauseDetailedStarts(ms: number): void;
  /** The plain AI lease's TTL in seconds (`AI_LEASE_TTL_SECONDS`): the classifier's call runs under it. */
  aiLeaseTtlSeconds(): number;
  /** Part A4: the chosen build's GLB finished for its version (clearcoat, swatches, box UVs), in the builder's thread. */
  finishGlb(input: AgentFinishInput): Promise<AgentFinishOutput>;
  /** Part A5: the round's correction rows (a DETAILED revision has exactly one: the vendor's sentence). */
  roundCorrections(run: ClaimedRun): Promise<CorrectionRow[]>;
  /** Part A5: whether a sentence's author still holds the OBJECT_CAPTURE consent (`PhotoModelService.authorConsentHolds`). */
  authorConsentHolds(userId: string): Promise<boolean>;
  /** OC-27 step 1: the finish version a first round is recorded with (`PHOTO_MODEL_FINISH_VERSION`). Absent: `f1`. */
  finishVersion?(): FinishVersion;
  /** OC-27 D1: whether a round is recorded with the COMPLEX long calls (`PHOTO_MODEL_COMPLEX_LONG_CALLS`). Absent: off. */
  longCalls?(): boolean;
  /** OC-29 D and E: whether an `sc-4c` round is recorded with the lean cost rules (`PHOTO_MODEL_COST_MODE=lean`). Absent: off. */
  leanCost?(): boolean;
  /** OC-30 step 0: whether an `sc-4f` round is recorded with the marks gate (`PHOTO_MODEL_MARKS_GATE`). Absent: off. */
  marksGate?(): boolean;
  /** OC-30 step 2: the material library and the pick in the finish's thread. Absent: no round selects materials. */
  library?: {
    /** The release new rounds pick from (`MATERIAL_LIBRARY_VERSION`). */
    version(): string;
    pool(version: string): Promise<LibraryMaterialRow[]>;
    material(slug: string, revision: number): Promise<Pick<AgentFinishLibraryInput, 'row' | 'maps'> | null>;
    pick(input: MaterialPickInput): Promise<MaterialPickOutput>;
  };
  /** OC-30 step 6: the product-mask service. Absent: none in this deployment, so no round asks for boxes or masks. */
  perception?: PerceptionClient;
}

/** A finish thread's error code as the report's closed code (`AgentFinishError`); kept here so the loop never loads gltf-transform. */
const FINISH_THREAD_ERRORS: ReadonlySet<string> = new Set<AgentFinishError>(['TIMEOUT', 'MEMORY', 'INPUT', 'FAILED']);
const finishErrorOf = (code: unknown): AgentFinishError => (typeof code === 'string' && FINISH_THREAD_ERRORS.has(code) ? code as AgentFinishError : 'FAILED');

const NO_WORKER = { tries: 0, done: false, failureCode: null, deadlinePassed: false } as const;
/**
 * The number of checks the agent's `check` tool names: the classified tier's, for the whole round. The tool definitions are
 * part of what a thinking block's signature records, so they never change mid-round (an escalation adds its check in text).
 */
/** Whether an earlier user message told the agent to finish now (E4 or the budget line): the cap is never raised after it. */
const toldToFinish = (transcript: Transcript): boolean => transcript.messages.some((message) => message.role === 'user'
  && message.content.some((block) => block.type === 'text' && (block.text === TEXT.finishNow || block.text === TEXT.budgetNearlyUsed || block.text === SC4C_COST_TEXT.contextNearlyFull)));
const toolChecks = (work: Pick<DetailedWork, 'tier' | 'revision'>, run: Pick<ClaimedRun, 'promptVersion'>): number => effectiveTier({ tier: work.tier ?? AGENT_DEFAULT_TIER, revision: work.revision }, tierRules(run))!.checks;
/** OC-29 C: the tier rules of a run's version (`sc-4c`: one review a round). */
const tierRules = (run: Pick<ClaimedRun, 'promptVersion'>): { oneReview?: boolean } => (sc4c(run) ? { oneReview: true } : {});
const guardOf = (work: Pick<DetailedWork, 'seq' | 'transcriptSha' | 'check'>): WorkGuard =>
  ({ seq: work.seq, transcriptSha: work.transcriptSha, check: work.check ? { seq: work.check.seq, transcriptSha: work.check.transcriptSha } : null });
function sizeOf(value: Pick<PhotoModelProduct, 'width' | 'depth' | 'height'> | Record<string, unknown>): { width: number; depth: number; height: number } | null {
  const { width, depth, height } = value;
  return typeof width === 'number' && typeof depth === 'number' && typeof height === 'number' && [width, depth, height].every((side) => Number.isFinite(side) && side > 0)
    ? { width, depth, height } : null;
}
/**
 * Part A5: the most of a base version's program a revision round carries in its prompt: the build tool's own cap for Python
 * (64 KiB, about 16 000 tokens). Every rebuild sends an edited copy again inside its `tool_use`, and the counted prompt is at
 * most 100 000 tokens; a text block holds at most 100 000 characters.
 */
export const AGENT_REVISION_SOURCE_MAX_BYTES = 64 * 1024;
/** A stored draft's evidence, read back into closed shapes (`{part, photos: int[]}`); at most 64, one per part of a build. */
function evidenceOf(value: unknown): FinishEvidence[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => (isRecord(raw) && typeof raw.part === 'string' && raw.part.length <= 64 && Array.isArray(raw.photos)
    ? [{ part: raw.part, photos: raw.photos.filter((photo): photo is number => int(photo, 0, 63)).slice(0, 64) }] : [])).slice(0, AGENT_MAX_PARTS);
}
/**
 * Prompt version `sc-2` (spec §17 items 93–100): rulers, frame hints, the finish-time swatch check; an `sc-1` run keeps `sc-1`.
 * `sc-3` (OC-20) keeps all of `sc-2` and adds the mandatory steps (`sc3`); an `sc-2` run keeps `sc-2`.
 */
const sc2 = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC2);
/** OC-27 0.2: ordered, so a later version (`sc-4`) keeps every `sc-2` and `sc-3` gate. */
const sc3 = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3);
/** OC-27 §4.2a correction 5: `sc-4a` and later: `finish` takes colour regions (`agentTools`), read and kept through FINISH. */
const sc4a = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4A);
/**
 * OC-27 step 2 part 1: `sc-4b` and later: the construction texts, the worker's `plan` mode (no union, clay previews), checks
 * on a part's pieces as one (`unitePieces`), the embedding probe, and no measure with a build in one turn (a bounded gate).
 * The build-source stubs of a pruned conversation were taken out in the review of step 2 (they edited earlier turns).
 */
const sc4b = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B);
/**
 * OC-27 §5.0c: `sc-4c` and later: each part's shape in `measure` (and its update form), the shape texts, and the per-part
 * form lines on every build of a first round (`agent-form.ts`; lines only, never a refusal).
 */
const sc4c = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C);
/** OC-27 §5.0g: `sc-4d` and later declare joints in `measure`; each build of a first round is read for them (`agent-joints.ts`). */
const sc4d = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D);
/**
 * OC-27 D (§5.0h): `sc-4e` and later take marks in `measure`, solve the front photo's camera from them (`agent-marks.ts`) and
 * draw the build's outline over the front photo once for the agent (its first build after the camera) and for the reviewer.
 */
const sc4e = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4E);
/**
 * OC-27 §5.0i (`sc-4f`): the calls a review may make, reserved at its start: the version's cap, less what the round needs after
 * it (a rebuild and the finish-now margin, `AGENT_FINISH_NOW_CALLS`). Under 2 (`AGENT_REVIEW_MIN_CALLS_SC4F`): no review.
 */
/** OC-30 step 0 (architect review): the fewest calls a reserved review takes (a zoom turn and an answer); fewer, it is waived. */
const AGENT_REVIEW_MIN_CALLS_SC4F = 2;
const reviewCapOf = (run: Pick<ClaimedRun, 'roundCalls'>, tier: Pick<AgentTier, 'callCap'>): number =>
  Math.min(AGENT_REVIEW_MAX_CALLS_SC4C, tier.callCap - run.roundCalls - AGENT_FINISH_NOW_CALLS - 1);
/** OC-27 §5.0i and OC-30 step 0: the review's reserved calls, structural escalation, refused tries not counted, the joint fixes, the marks gate behind its switch. */
const sc4f = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4F);
/** OC-30 step 4 (`sc-5a`): a new review replaces the reviewed build (its parts, the parts its review named, and `lined`: its drift may be said again). */
const withoutReviewed = (gates: GateState): GateState => {
  const { reviewed: _old, ...rest } = gates;
  return rest;
};
/** OC-30 step 4 (`sc-5a`): a build log's stored V1 entry read back for the version report; null when it does not read. */
function v1EntryOf(value: unknown): V1Entry | null {
  if (!isRecord(value)) return null;
  const names = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((name): name is string => typeof name === 'string' && name.length <= 140).slice(0, 64) : []);
  const drift = isRecord(value.drift) && [value.drift.build, value.drift.removed, value.drift.hidden, value.drift.moved].every((n) => int(n, 0, 10_000)) ? {
    build: value.drift.build as number, removed: value.drift.removed as number, hidden: value.drift.hidden as number, moved: value.drift.moved as number,
  } : null;
  const off = typeof value.offCentreMm === 'number' && Number.isFinite(value.offCentreMm) ? value.offCentreMm : null;
  return {
    hidden: names(value.hidden), others: int(value.others, 0, 10_000) ? value.others : 0, twins: names(value.twins), ...(drift ? { drift } : {}),
    ...(off !== null ? { offCentreMm: off } : {}), ...(value.unread === true ? { unread: true as const } : {}),
  };
}
/** OC-30 step 4: the code-only checks V1 and the joints' footprint and hidden-end rules (`sc-5a`). */
const sc5a = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => promptVersionAtLeast(run.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5A);
/**
 * OC-30 step 5: the closed-question review (the versions of `PHOTO_MODEL_CLOSED_REVIEW_VERSIONS`, by name; first rounds). The ONE predicate of the new review: `startCheck`,
 * the `check` tool's waiver, `check`, `endReview` and `afterBuild` ask it. A revision round keeps the old review (it changes
 * parts away from the photos on purpose).
 */
export const closedReview = (run: Pick<ClaimedRun, 'promptVersion'>, work: Pick<DetailedWork, 'revision'>): boolean => !work.revision && PHOTO_MODEL_CLOSED_REVIEW_VERSIONS.includes(run.promptVersion);
/** The fewest calls a reserved review takes: the closed-question review is one call without tools. */
const reviewMinCalls = (run: Pick<ClaimedRun, 'promptVersion'>, work: Pick<DetailedWork, 'revision'>): number => (closedReview(run, work) ? 1 : AGENT_REVIEW_MIN_CALLS_SC4F);
/** Fewer answers than this are not a review (code review: a cut answer must not pass as one). */
const CLOSED_REVIEW_MIN_ANSWERS = 20;
/** The most contradictions the check's result lists whole. */
const CLOSED_REVIEW_LINES_MAX = 10;
const contradictionLine = (each: Comparison): string => SC5B_TEXT.contradiction(questionSubject(each.q), each.photos, answerText(each.q, each.answer), each.reading ?? '', each.parts);
const readingEntryOf = (compared: readonly Comparison[]): ReadingEntry => ({
  agree: compared.filter((each) => each.verdict === 'agree').length, contradict: compared.filter((each) => each.verdict === 'contradict').map((each) => each.q),
  unread: compared.filter((each) => each.verdict === 'unread').length, cannotTell: compared.filter((each) => each.verdict === 'cannot_tell').length,
});
/**
 * OC-30 step 2: whether this round has code pick its library materials: its version is one of the named ones, its finish is
 * `f4` (`selectsMaterials`) and a release with rows was recorded at PREPARE. Every rule of the step asks this and nothing else.
 */
const materialSelection = (run: Pick<ClaimedRun, 'promptVersion'>, work: Pick<DetailedWork, 'finishVersion' | 'library'>): boolean => work.library !== undefined && selectsMaterials(run.promptVersion, work.finishVersion);
/** OC-33: the versions with the run control for Claude 5.6, by name (`sc-5g`). Every rule of it asks this. */
const controlled = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => PHOTO_MODEL_RUN_CONTROL_VERSIONS.includes(run.promptVersion);
/** OC-40 (`sc-5h`): whether the photo list of the system prompt names every photo's view. */
const photoViews = (run: Pick<ClaimedRun, 'promptVersion'>): boolean => PHOTO_MODEL_PHOTO_VIEW_VERSIONS.includes(run.promptVersion);
/** Whether the round's first real build is still to come (a calculator build of `sc-5g` is none). */
const firstBuildDue = (work: Pick<DetailedWork, 'builds' | 'buildLog'>): boolean => work.builds === 0 || (work.buildLog.length > 0 && work.buildLog.every((entry) => entry.calculation === true));
/** An overlay reference's camera ([yaw, pitch, roll, focal, x, y, z]) as the renderer takes it. */
const overlayCameraOf = (cam: readonly number[], aspect: number): OverlayCamera => ({
  yawDeg: cam[0]!, pitchDeg: cam[1]!, rollDeg: cam[2]!, focal: cam[3]!, at: { x: cam[4]!, y: cam[5]!, z: cam[6]! }, aspect,
});
/** OC-27 `sc-4b`: one rigid part inside a soft one, as the agent reads it. */
/**
 * OC-29 D and E: the round runs under the lean cost rules (`work.lean`, recorded at PREPARE only for `sc-4c` rounds with
 * `PHOTO_MODEL_COST_MODE=lean`). Every lean rule asks this; without it a round is as before, byte for byte.
 */
const leanRules = (run: Pick<ClaimedRun, 'promptVersion'>, work: Pick<DetailedWork, 'lean'>): boolean => sc4c(run) && work.lean === true && !sc4f(run);
/**
 * OC-30 step 0 (`sc-4f`, S0.4): a lean sc-4f round takes one lever only, the one its replay shows cheaper: a SIMPLE or MODERATE
 * round's review on Sonnet (`leanReviewerTier`), with no Opus re-review at three differences (a refused Sonnet review is still
 * asked of Opus once). The lean texts, effort, build phase and escalation threshold (`leanRules`) are not sc-4f's.
 */
const sonnetReview = (run: Pick<ClaimedRun, 'promptVersion'>, work: Pick<DetailedWork, 'leanReview'>): boolean => sc4f(run) && work.leanReview === true;
/**
 * OC-29 (lean): the row the agent's calls run at: one fixed effort per conversation (`leanAgentTier`): a COMPLEX round's Opus
 * conversation and its Sonnet build phase at medium until an escalation (Opus high), as every lean agent conversation.
 */
function agentTierOf(run: Pick<ClaimedRun, 'promptVersion'>, work: DetailedWork): AgentTier | null {
  const tier = effectiveTier(work, tierRules(run));
  if (tier && controlled(run)) return controlAgentTier(tier, work);
  return tier && leanRules(run, work) ? leanAgentTier(tier, work) : tier;
}
/**
 * OC-29 D (lean, architect review): what the look-ahead before an agent call prices: the previous prompt plus 40 000 tokens of
 * headroom, at least the default 100 000 and at most the client's 200 000 ceiling (`AGENT_SC4C_MAX_PROMPT_TOKENS`, which stays
 * the call's hard limit). Without lean an `sc-4c` agent call prices the ceiling, as before.
 */
export const leanLookAheadTokens = (promptTokens: number): number => Math.min(AGENT_SC4C_MAX_PROMPT_TOKENS, Math.max(AI_CONVERSE_LIMITS.maxPromptTokens, promptTokens + AGENT_LEAN_LOOK_AHEAD_HEADROOM));
export const AGENT_LEAN_LOOK_AHEAD_HEADROOM = 40_000;
/** OC-33 (`sc-5g`): when a crossed monthly ceiling is looked at again before a round is ended for it. */
const CEILING_RECHECK_MS = 10 * 60_000;
const agentLookAhead = (run: Pick<ClaimedRun, 'promptVersion'>, work: Pick<DetailedWork, 'lean' | 'promptTokens'>): number => (leanRules(run, work) || controlled(run) ? leanLookAheadTokens(work.promptTokens) : agentPromptLimit(run));
const embeddedLine = (found: EmbeddedPart): string => SC4B_TEXT.embeddedPart(found.part, found.soft, found.depthMm, found.axis, found.z);
/** OC-27 §5.0f (`sc-4c`): the declared crowns and rounded edges a build clearly lacks, as the agent reads them. */
const formHeldText = (held: readonly FormHeld[]): string => SC4C_TEXT.formHeld(held.map((found) => SC4C_TEXT.formHeldPart(found.part, found.what, found.measuredMm, found.declaredMm)));
/**
 * OC-27 `sc-4b`: the build as the checks that match parts by name read it: a part's pieces (`<part>_<k>`) as one part
 * (`unitePieces`). Earlier versions read the build as it is. The agent's build result, the stability check and the stored
 * files always see the pieces as built (the drift check unites base and build itself: `revisionDrift`). `table`: the round's
 * accepted measure table, whose separate rows of a `<part>_<k>` family keep those parts apart; every site passes the same
 * one (the round's `gates.table`), so FINISH reads the build as the loop accepted it.
 */
function checkView<R extends Pick<PhotoModelSculptReport, 'parts' | 'merged'>>(run: Pick<ClaimedRun, 'promptVersion'>, report: R, glb: Uint8Array | null, table: MeasureTable | null | undefined): { report: R; glb: Uint8Array | null; pieces: Set<string> } {
  if (!sc4b(run)) return { report, glb, pieces: new Set() };
  const united = unitePieces(report, glb, table?.parts.map((row) => row.part) ?? []);
  return { report: united.report, glb: united.glb, pieces: new Set(united.groups.flatMap((group) => group.pieces)) };
}
/** OC-20 (architect review): the share of the call cap after which a round with no build gets no more gate refusals. */
const AGENT_GATE_NO_BUILD_SHARE = 0.5;
/** OC-20 C5: a forma script's unit line. */
const UNITS_MM = /\bunits\s*\(\s*["']mm["']\s*\)/;
/** OC-20: what a turn's answered zooms were (the photo of each crop, and the agent's label), read from the results and the uses. */
function zoomsMade(uses: readonly ToolUse[], results: readonly StoredUserBlock[]): { photo: number; part: string | null }[] {
  const byId = new Map(uses.map((use) => [use.id, use]));
  return results.flatMap((block) => {
    if (block.type !== 'tool_result' || block.is_error) return [];
    const image = block.content.find((part) => part.type === 'image');
    const use = byId.get(block.tool_use_id);
    if (!image || image.type !== 'image' || image.ref.kind !== 'zoom' || use?.name !== 'zoom') return [];
    return [{ photo: image.ref.photo, part: zoomLabelOf(use.input) }];
  });
}
/** OC-33 (`sc-5g`): the regions of a zoom use: its `regions`, or the use itself in the one-region form. */
const zoomRegionsOf = (input: Record<string, unknown>): unknown[] => (Array.isArray(input.regions) ? input.regions : [input]);
/** The parts a region's `part` names, separated by commas; [null] for none. */
const zoomPartsOf = (region: unknown): (string | null)[] => {
  const names = isRecord(region) && typeof region.part === 'string' ? region.part.split(',').map((part) => zoomLabelOf({ part })).filter((part): part is string => part !== null) : [];
  return names.length > 0 ? [...new Set(names)] : [null];
};
/**
 * OC-33 (`sc-5g`): what a turn's zooms showed: `n` regions, and each region's photo once for every part it names. A result holds, region by
 * region in the use's order, an image and its line, or a line alone for one not shown (`zoomRegions`), so a refused one shifts nothing.
 */
function zoomRegionsMade(uses: readonly ToolUse[], results: readonly StoredUserBlock[]): { n: number; made: { photo: number; part: string | null }[] } {
  const byId = new Map(uses.map((use) => [use.id, use]));
  const made: { photo: number; part: string | null }[] = [];
  let n = 0;
  for (const block of results) {
    const use = block.type === 'tool_result' ? byId.get(block.tool_use_id) : undefined;
    if (block.type !== 'tool_result' || use?.name !== 'zoom') continue;
    const regions = zoomRegionsOf(use.input);
    let at = 0;
    for (const part of block.content) {
      if (part.type === 'text') at += 1;
      else if (part.ref.kind === 'zoom') {
        n += 1;
        for (const name of zoomPartsOf(regions[at])) made.push({ photo: part.ref.photo, part: name });
      }
    }
  }
  return { n, made };
}
/** OC-20: a reviewer's last final answer (an assistant message without a tool use), or null. */
function lastAnswer(transcript: Transcript): string | null {
  for (const message of [...transcript.messages].reverse()) {
    if (message.role !== 'assistant' || message.content.some((block) => block.type === 'tool_use')) continue;
    const text = textOf(message.content).trim();
    if (text !== '') return text;
  }
  return null;
}
/** OC-20 C7.2: the zooms a reviewer's conversation holds (its answered zoom results). */
const reviewerZooms = (transcript: Transcript): number => transcript.messages.reduce((sum, message) => sum + (message.role !== 'user' ? 0
  : message.content.filter((block) => block.type === 'tool_result' && !block.is_error && block.content.some((part) => part.type === 'image' && part.ref.kind === 'zoom')).length), 0);
/** The texture fixes (§17): how often a material's swatches may be refused at the finish call in a round, and the record's cap. */
const SWATCH_MAX_REFUSALS = 2;
const SWATCH_WARNED_MAX = 64;
const SWATCH_REFUSED_ADVICE = 'For each, give another swatch in ORIGINAL photo pixels whose colour matches the material (up to 3 per material, best first: a flat, '
  + 'evenly lit patch with no reflections, nothing else in it), or leave it out to keep the flat colour, and call finish again. A material is '
  + `refused at most ${SWATCH_MAX_REFUSALS} times; after that its swatches are used if they pass and left out if not.`;
/**
 * OC-27 decision (review of step 1): a colour region never costs the vendor the finish. A material's colour region problem
 * (one the parse or `colourRegionChecks` left out; under `f2` also one its measurement refused, or regions that disagree)
 * refuses `finish` at most once per material (`region:<material>`; `region:*` for an entry that names no material), never
 * near the round's end, and only while the material is under the swatch guard's `SWATCH_MAX_REFUSALS`: it is one of them
 * (the bare `<material>`, at most once per finish call). After that, or near the end, the region is left out and recorded.
 */
const COLOUR_REGION_ADVICE = 'For each, give another colour region in ORIGINAL photo pixels: a lit, camera-facing patch of that material alone on an overview '
  + 'photo (never a close-up), with no floor, shadow, seam or highlight in it, or leave it out, and call finish again. A material\'s colour regions are '
  + 'refused once; after that a region that cannot be used is left out.';
const regionKey = (material: string | null): string => `region:${material ?? '*'}`;
/** Whether a colour region problem of `material` may still refuse `finish` (the caller holds the near-end rule). */
const regionMayRefuse = (warned: readonly string[], material: string | null): boolean =>
  !warned.includes(regionKey(material)) && (material === null || warned.filter((key) => key === material).length < SWATCH_MAX_REFUSALS);
/** OC-30 step 2: why the pick left a region out, in words. */
const pickRegionReason = (code: MaterialPick['regions'][number]['code'], photo: number): string => (code === 'REGION_OFF_PRODUCT' ? 'it is off the product' : code === 'REGION_COLOUR' ? 'its colour is far from the material\'s in this build (another part or the floor?)'
  : code === 'ACCEPTED' ? 'used' : colourRegionReason(code, photo, undefined));
/** OC-27: why a colour region cannot be used, as the agent reads it (`photo`, `size`: the region's photo, when it names one). */
function colourRegionReason(code: ColourRegionDropCode | ColourRegionRefusal | 'REGION_EXTRA', photo: number | null, size: PhotoSize | undefined, materials = AGENT_MAX_SWATCH_MATERIALS): string {
  switch (code) {
    case 'REGION_SHAPE': return 'it is not a region: each needs material (a material name of the script), photo (an integer) and x0, y0, x1, y1 (numbers)';
    case 'REGION_EXTRA': return `more than ${AGENT_MAX_COLOUR_REGIONS} regions of one material; only the first ${AGENT_MAX_COLOUR_REGIONS} are read`;
    case 'REGION_MATERIALS': return `colour regions are read for at most ${materials} materials`;
    case 'REGION_NO_MATERIAL': return 'the build has no material of that name';
    case 'REGION_NO_PHOTO': return `there is no photo ${photo}`;
    case 'REGION_OUTSIDE': return size ? `the region is not inside photo ${photo} (${size.width}x${size.height})` : 'the region is not inside its photo';
    case 'REGION_SMALL': return 'the region is too small to read a colour from';
    case 'REGION_LARGE': return `the region is too large (at most ${Math.round(COLOUR_REGION_MAX_SHARE * 100)} % of the photo): box one surface of the material`;
    case 'REGION_MIXED': return 'the region holds two different tones (another material, a shadow, a seam or the floor)';
    case 'REGION_GLARE': return 'the region shows highlights or glare';
    case 'REGION_UNREADABLE': return 'the region could not be read';
    case 'REGION_CLOSE_UP': return `photo ${photo} is a close-up; a colour region must be on an overview photo`;
  }
}
/**
 * OC-27: one colour region the agent is told about: its material, where it is, why it cannot be used, and (§4.2a correction
 * 5, OC-27 decision 2) when it lies wholly inside its photo's overview size, the frame line with the factor: the frame alone
 * never refuses, only beside a reason the region cannot be used.
 */
function colourRegionLine(material: string | null, region: Omit<FinishColourRegion, 'material'> | null, reason: string, sizes: readonly PhotoSize[], edge: number): string {
  const size = region ? sizes[region.photo] : undefined;
  const suspect = region && size ? overviewFrameSuspect(region, size, edge) : null;
  const where = region ? ` on photo ${region.photo} (x ${region.x0}..${region.x1}, y ${region.y0}..${region.y1})` : '';
  return `${material === null ? 'colour_regions' : `colour region of ${material}`}${where}: ${reason}${region && size && suspect ? `; ${overviewFrameText(region, size, suspect)}` : ''}`;
}
/**
 * OC-21c (`sc-3`): after a size refusal, so a too-small swatch is not simply dropped (a flat colour loses the grain
 * altogether): a larger region, else the largest there is again (after two refusals FINISH applies it).
 */
const SWATCH_SIZE_ADVICE = 'A swatch refused for its size: give a larger region of the material, from a close-up photo when one shows it. If no photo '
  + 'shows a larger flat region, give the largest one you can find again rather than leaving the material out.';
/**
 * OC-21c: the materials a revision holds to the swatch size rule: those whose texture the sentence asks about
 * (`textureRequestMaterials`), and those whose base swatch was too small (its finish report's `lowResolution`, or a base
 * swatch region under its photo's minimum, `sizes` by photo index). Sorted, each once.
 */
export function revisionHeldMaterials(request: string, parts: readonly { name: string; material: string | null }[], swatches: readonly FinishSwatch[], finish: unknown, sizes: readonly PhotoSize[]): string[] {
  // The base's swatch materials count as parts of their own name (a base that recorded no parts still has its swatches).
  const held = new Set(textureRequestMaterials(request, [...parts, ...swatches.map((swatch) => ({ name: swatch.material, material: swatch.material }))]));
  const reports = isRecord(finish) && Array.isArray(finish.swatches) ? finish.swatches.filter(isRecord) : [];
  for (const entry of reports) if (typeof entry.material === 'string' && isRecord(entry.lowResolution)) held.add(entry.material);
  for (const swatch of smallSwatchRegions(swatches, sizes)) held.add(swatch.material);
  return [...held].filter((name) => name.length >= 1 && name.length <= 64).sort().slice(0, AGENT_MAX_PARTS);
}
/** OC-18 C1: the line for a region that lies wholly inside the overview's size (the agent's own numbers, nothing of the photo). */
export function overviewFrameText(region: { photo: number; x0: number; y0: number; x1: number; y1: number }, size: PhotoSize, suspect: { width: number; height: number; factor: number }): string {
  const f = (v: number): number => Math.round(v * suspect.factor);
  return `the region x ${region.x0}..${region.x1}, y ${region.y0}..${region.y1} lies wholly inside ${suspect.width}x${suspect.height}, the size of photo ${region.photo}'s overview, `
    + `but coordinates are ORIGINAL pixels (photo ${region.photo} is ${size.width}x${size.height}; read the rulers). If you read these numbers off the overview image, `
    + `multiply them by ${suspect.factor}: x ${f(region.x0)}..${f(region.x1)}, y ${f(region.y0)}..${f(region.y1)}.`;
}
/**
 * OC-27 decision 1 (review of step 1): the colour regions a version keeps: without those FINISH's measurement refused (a
 * material's i-th region is its i-th `measured` row, as `referenceOf` reads them), so a revision does not give them again.
 * A material with no `measured` (`f1`, a pin, a revised colour, no swatch, a failed finish) keeps its regions as given.
 */
function measuredColourRegions(regions: readonly FinishColourRegion[], report: Pick<AgentFinishReport, 'swatches'>): FinishColourRegion[] {
  const seen = new Map<string, number>();
  return regions.filter((region) => {
    const i = seen.get(region.material) ?? 0;
    seen.set(region.material, i + 1);
    const row = report.swatches.find((swatch) => swatch.material === region.material && swatch.measured)?.measured?.regions[i];
    return !row || row.code === 'MEASURED';
  });
}
/** A stored draft's swatches (`widthMm`), read back into closed shapes. */
function finishSwatchesOf(value: unknown): FinishSwatch[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => (isRecord(raw) && typeof raw.material === 'string' && [raw.photo, raw.x0, raw.y0, raw.x1, raw.y1].every((side) => int(side, 0, 100_000))
    && typeof raw.widthMm === 'number' && Number.isFinite(raw.widthMm)
    ? [{ material: raw.material, photo: raw.photo as number, x0: raw.x0 as number, y0: raw.y0 as number, x1: raw.x1 as number, y1: raw.y1 as number, widthMm: raw.widthMm }] : [])).slice(0, AGENT_MAX_SWATCHES);
}
/**
 * Whether a swatch's colour refusal was its lightness, and which way (the build loop's line to the agent): by the L* bound
 * where the f1 guards held the region (f1, and every f2 region that is not normalised), by the luminance ratio against its
 * reference's guard set where f2 normalises it (OC-27 B1, §4.2a correction 1). Null: hue or chroma.
 */
export function swatchLightnessRefusal(report: Pick<AgentFinishSwatchReport, 'deltaL' | 'normalise'>): 'darker' | 'lighter' | null {
  const held = report.normalise?.outcome === 'NORMALISE' && report.normalise.reference ? report.normalise : null;
  if (held && held.yRatio !== null) {
    const guards = SWATCH_F2_GUARDS[held.reference!];
    return held.yRatio < guards.minYRatio ? 'darker' : held.yRatio > guards.maxYRatio ? 'lighter' : null;
  }
  return report.deltaL !== null && Math.abs(report.deltaL) > SWATCH_MAX_DELTA_L ? (report.deltaL < 0 ? 'darker' : 'lighter') : null;
}
/** The size of an encoded image, as it is sent. */
const imageSize = async (image: Buffer): Promise<PhotoSize> => {
  const meta = await sharp(image).metadata();
  return { width: meta.width ?? 0, height: meta.height ?? 0 };
};
/** Never an empty text block: the client refuses one (AI_REQUEST_INVALID), and a refused request ends the round with what it has. */
const said = (text: string): string => (text.trim() === '' ? '(no text)' : text);
const errorResult = (id: string, text: string): StoredUserBlock => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: said(text) }], is_error: true });
const textResult = (id: string, text: string): StoredUserBlock => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: said(text) }] });

/** P0 merge review B1: what a look-ahead before a converse call prices: the tier's model and converse's largest prompt. */
export interface ConverseLookAhead { model: string; promptTokens: number }
export const converseLookAhead = (tier: Pick<AgentTier, 'model'>, promptTokens: number = AI_CONVERSE_LIMITS.maxPromptTokens): ConverseLookAhead => ({ model: tier.model, promptTokens });
/** OC-29 A1: the agent's prompt limit (`sc-4c`: the client's ceiling, priced so by its look-ahead); every other call keeps the default. */
const agentPromptLimit = (run: Pick<ClaimedRun, 'promptVersion'>): number => (sc4c(run) ? AGENT_SC4C_MAX_PROMPT_TOKENS : AI_CONVERSE_LIMITS.maxPromptTokens);

/**
 * Whether a resolved conversation is one `AiClient.converse` takes (its own limits, `AI_CONVERSE_LIMITS`). Asked before a
 * call is counted: a request over a limit is not sent at all (the round ends as for too large an input), rather than being
 * refused by the client as AI_REQUEST_INVALID after the call was counted.
 */
export function withinConverseLimits(messages: readonly AiConverseMessage[], images: number, maxImages: number = AI_CONVERSE_LIMITS.maxImages): boolean {
  if (messages.length > AI_CONVERSE_LIMITS.maxMessages || images > maxImages) return false;
  return messages.every((message) => message.content.length >= 1 && message.content.length <= AI_CONVERSE_LIMITS.maxBlocks
    && (message.role !== 'user' || message.content.every((block) => block.type !== 'tool_result' || (block.content.length >= 1 && block.content.length <= AI_CONVERSE_LIMITS.maxToolResultBlocks))));
}
/**
 * OC-29 A1: what the agent's next request does about its size, from the previous call's prompt (`work.promptTokens`) and the
 * conversation's images. Before `sc-4c` (`appendOnly` false) it prunes over the spec §5.2 limits; under `sc-4c` it never
 * prunes: it says "nearly full" once near the limits, and a request that would cross one is not sent (the round finishes).
 */
export function agentContextAction(appendOnly: boolean, promptTokens: number, images: number, imageChars = 0, limits: AgentImageLimits = USUAL_IMAGE_LIMITS): 'send' | 'prune' | 'nearlyFull' | 'finish' {
  if (!appendOnly) return promptTokens > AGENT_PRUNE_ABOVE_TOKENS || images > AGENT_PRUNE_ABOVE_IMAGES ? 'prune' : 'send';
  if (promptTokens > AGENT_SC4C_MAX_PROMPT_TOKENS || images > limits.maxImages || imageChars > limits.maxChars) return 'finish';
  return promptTokens >= AGENT_SC4C_FULL_TOKENS || images >= limits.fullImages || imageChars >= limits.fullChars ? 'nearlyFull' : 'send';
}
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n[cut]` : text);
const isMajor = (name: string): name is 'build' | 'check' | 'finish' => name === 'build' || name === 'check' || name === 'finish';
const budgetCodeOf = (crossed: CaptureCeilingsCrossed): string | null => (crossed.app || crossed.capture || crossed.build ? 'AI_BUDGET_EXCEEDED' : crossed.vendor ? PHOTO_MODEL_VENDOR_BUDGET_CODE : null);

type Loaded = { transcript: Transcript } | { outcome: PhotoModelRowOutcome };
type BuildRead =
  | { report: PhotoModelSculptReport; facts: GlbFacts | null; geometry: GeometryCheck; glb: Buffer | null }
  | { missing: true }
  | { outcome: PhotoModelRowOutcome };

export class PhotoModelAgentLoop<C extends AgentClaim> {
  constructor(private readonly host: AgentHost<C>) {}

  /** One step of a DETAILED run. */
  async step(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    claim.agent ??= { startedAt: Date.now(), paidCalls: 0, hops: 0, writer: randomUUID(), images: new Map() };
    claim.agent.hops += 1;
    switch (run.step) {
      case 'PREPARE': return this.prepare(run, claim);
      case 'CLASSIFY': return this.classify(run, claim);
      case 'AGENT': return this.agent(run, claim);
      case 'AGENT_BUILD': return this.afterBuild(run, claim);
      case 'AGENT_CHECK': return this.check(run, claim);
      case 'FINISH': return this.finish(run, claim);
      case 'RENDER': return this.host.afterRender(run, claim);
      // READY is never claimed; no FAST step is a DETAILED run's.
      default: return this.host.fail(run, 'ROUND_NOT_SUPPORTED');
    }
  }

  // ------------------------------------------------------------------------------------------------------------ PREPARE

  private async prepare(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    // Part A5: a revision round re-opens the loop on the base version's program (spec §5.6).
    if (run.round.origin !== 'FIRST') return this.prepareRevision(run, claim);
    const size = sizeOf(claim.product);
    if (missingPhotoSlots(claim.set.slots).length > 0 || !size) return this.host.fail(run, 'NOT_READY_TO_BUILD');
    // No language reference, no agent: the deployment's fault. DETAILED starts pause; the vendor reads "service unavailable".
    if (!this.host.formaSpec()) {
      this.host.pauseDetailedStarts(PHOTO_MODEL_SCULPT_PAUSE_MS);
      return this.host.fail(run, 'SCULPT_UNAVAILABLE');
    }
    const plan = await this.photoPlanOf(run, claim);
    if (!('photos' in plan)) return plan.outcome;
    const content = this.overviewBlocks(plan.photos);
    // OC-21 B (`sc-3`): the run's material hint and the exact colours in the vendor's words.
    const hint = sc3(run) ? run.materialHint ?? null : null;
    const colours = sc3(run) ? colourDemandsOf([{ text: claim.product.name, source: 'product' }, { text: claim.product.category, source: 'product' }, { text: hint, source: 'hint' }]) : [];
    content.push({ type: 'text', text: agentOpeningText({ name: claim.product.name, category: claim.product.category, ...size }, { hint, colours: colours.length > 0 ? colourDemandsText(colours) : null }) });
    // OC-27 step 1: a first round takes the deployment's finish version (default f1).
    return this.open(run, claim, { photos: plan.photos, shas: plan.shas, size, content, tier: null, colours, finishVersion: this.host.finishVersion?.() ?? 'f1' });
  }

  /** The round's photos (all of the set, in set order) and their overviews' shas; the overviews must leave room for zooms and previews. */
  private async photoPlanOf(run: ClaimedRun, claim: C): Promise<{ photos: number[]; shas: string[] } | { outcome: PhotoModelRowOutcome }> {
    const frames = await this.framesOf(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    const photos = frames.map((_frame, index) => index);
    const shas: string[] = [];
    let chars = 0;
    try {
      for (const index of photos) {
        const overview = await overviewPhoto(frames[index]!, claim.set.frames[index], AGENT_OVERVIEW_EDGE, sc2(run));
        shas.push(sha256Hex(overview));
        chars += Math.ceil(overview.length / 3) * 4;
      }
    } catch {
      return { outcome: await this.host.retryOrFail(run, 'INPUTS_UNREADABLE') };
    }
    // The overviews are in every call of the round; they must leave room for zooms and previews.
    if (chars > AI_CAPTURE_IMAGE_DATA_CHARS / 2) return { outcome: await this.host.fail(run, 'INPUTS_UNREADABLE') };
    return { photos, shas };
  }

  private overviewBlocks(photos: readonly number[]): StoredUserBlock[] {
    const content: StoredUserBlock[] = [];
    for (const [position, index] of photos.entries()) {
      content.push({ type: 'text', text: `Photo ${index}:` }, { type: 'image', ref: { kind: 'photo', i: index }, ...(position === photos.length - 1 ? { fixed: true as const } : {}) });
    }
    return content;
  }

  /** The round's first message as transcript seq 0, after the set and the consent once more; then the round's state and its next step. */
  private async open(
    run: ClaimedRun, claim: C,
    input: { photos: number[]; shas: string[]; size: DetailedWork['size']; content: StoredUserBlock[]; tier: AgentTierName | null; revision?: RevisionWork; colours?: ColourDemand[]; colourReleases?: ColourRelease[]; finishVersion?: FinishVersion; library?: string | null },
  ): Promise<AgentStepResult> {
    const library = selectsMaterials(run.promptVersion, input.finishVersion) ? await this.libraryRelease(run, input.library) : null;
    const transcript: Transcript = { v: TRANSCRIPT_VERSION, seq: 0, messages: [{ role: 'user', content: input.content }] };
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return ended;
    const written = await this.writeTranscript(run, claim, transcript, TRANSCRIPT_WORDS.start, null);
    if ('outcome' in written) return written.outcome;
    const work: DetailedWork = {
      engine: 'DETAILED', photoPlan: { photos: input.photos, edge: AGENT_OVERVIEW_EDGE, shas: input.shas }, roundStartedAt: run.claimedAt.toISOString(), size: input.size, tier: input.tier,
      seq: 0, transcriptSha: written.sha256, after: written.after, builds: 0, lastBuilt: null, lastPassing: null, checksUsed: 0, noToolTurns: 0, cutOffs: 0, transients: 0, promptTokens: 0,
      calls: [], buildLog: [], ...(input.revision ? { revision: input.revision } : {}), ...(input.colours && input.colours.length > 0 ? { colours: input.colours } : {}),
      ...(input.colourReleases && input.colourReleases.length > 0 ? { colourReleases: input.colourReleases } : {}),
      // OC-27 step 1: the finish version and D1, fixed for the round (absent: f1, and today's call limits).
      ...(laterFinishOf(input.finishVersion) ? { finishVersion: laterFinishOf(input.finishVersion)! } : {}), ...(this.host.longCalls?.() === true ? { longCalls: true as const } : {}),
      ...(library ? { library } : {}),
      // OC-29 D and E: the lean cost rules, fixed for the round, and only for the newest prompt version.
      // OC-30 step 0 (S0.4): an sc-4f round records only its lean review (an older API, which reads sc-4f as sc-4e, sees no `lean`).
      ...(sc4c(run) && !sc4f(run) && this.host.leanCost?.() === true ? { lean: true as const } : {}),
      ...(sc4f(run) && this.host.leanCost?.() === true ? { leanReview: true as const } : {}),
      // OC-30 step 0 (owner D9): the marks gate, off unless the deployment turns it on, and only for sc-4f.
      ...(sc4f(run) && this.host.marksGate?.() === true ? { marksGate: true as const } : {}),
      ...(controlled(run) ? { control: newRunControl() } : {}),
    };
    // A first round is classified; a revision has its base's tier and goes to the agent at once (spec §5.6).
    return this.advance(run, input.revision ? 'AGENT' : 'CLASSIFY', work);
  }

  /**
   * Part A5 (spec §5.6): PREPARE of a revision round. The base version (the round's `baseVersionId`, which the runner's
   * guard read and held to the set's frames) is a DETAILED version with its tier, script and report; the round has exactly
   * the one sentence the route took, whose author still holds the consent. The first message carries the overviews, the
   * base build's three forma previews (when its report names the build), the base's program (`source.py` when it kept one,
   * else its forma script), its parts, swatches and evidence, and the sentence in a fenced data block. Nothing of the base
   * round's conversation is carried. No classifier: the tier is the base's (`draft.tier`), with the REVISE caps.
   */
  private async prepareRevision(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    // The route takes only a PARTS sentence on a DETAILED run; ANSWER and PHOTOS_ADDED rounds are refused before they are queued.
    if (run.round.origin !== 'CORRECTION' || run.round.layer !== 'PARTS') return this.host.fail(run, 'ROUND_NOT_SUPPORTED');
    const { base } = claim;
    const draft = base && isRecord(base.draft) ? base.draft : null;
    const report = base && isRecord(base.buildReport) ? base.buildReport : null;
    if (!base || base.id !== run.round.baseVersionId || base.engine !== 'DETAILED' || !base.script || !draft || !isAgentTierName(draft.tier) || !report) return this.host.fail(run, 'INTERNAL');
    const size = sizeOf(claim.product);
    if (missingPhotoSlots(claim.set.slots).length > 0 || !size) return this.host.fail(run, 'NOT_READY_TO_BUILD');
    if (!this.host.formaSpec()) {
      this.host.pauseDetailedStarts(PHOTO_MODEL_SCULPT_PAUSE_MS);
      return this.host.fail(run, 'SCULPT_UNAVAILABLE');
    }
    const rows = await this.host.roundCorrections(run);
    const row = rows.length === 1 ? rows[0]! : null;
    const request = row && row.layer === 'PARTS' && row.photo === null && row.render === null && row.counts === null ? cleanSentence(row.text) : null;
    if (!row || request === null) return this.host.fail(run, 'INTERNAL');
    // The sentence is sent in every call of the round: its author's consent first (and again before every call, `note`).
    if (!row.createdById || !(await this.host.authorConsentHolds(row.createdById))) return this.host.fail(run, 'CONSENT_WITHDRAWN');

    // The program: the Python source when the version kept one (what the agent wrote), else the version's forma script.
    let language: PhotoModelSculptLanguage = 'forma';
    let source = base.script;
    if (isRecord(report.files) && report.files.source === 'source.py') {
      const bytes = await this.get(run, photoModelVersionScriptKey(run.id, base.n, 'source.py'));
      if (bytes === 'UNAVAILABLE') return this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE');
      if (bytes !== 'MISSING') {
        try {
          source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          language = 'python';
        } catch {
          // Not text: the forma script stands in for it.
        }
      }
    }
    // The program rides in every call of the round: one too large for a prompt is not sent (nothing paid yet; the round is given back).
    if (Buffer.byteLength(source, 'utf8') > AGENT_REVISION_SOURCE_MAX_BYTES) return this.host.fail(run, 'BUILD_TOO_LARGE');

    // The drift check's baseline: the base's parts when FINISH recorded them. The size the base was made to is its recorded
    // declared size (compared as a declared size, A5 review 1); a version without one falls back to its parts' box. When it
    // differs from the round's, the base's boxes are scaled to the new size, so `changed` stays enforced (A5 review 4).
    const recorded = partBoxesFrom(report.partBoxes);
    const declaredBefore = isRecord(report.declaredSize) ? sizeOf(report.declaredSize) : null;
    const before = declaredBefore ?? (recorded ? sizeOfParts(recorded) : null);
    const sizeChanged = before !== null && (declaredBefore ? !sameDeclaredSize(declaredBefore, size) : !sameSize(before, size));
    const count = recorded?.length ?? (int(report.parts, 1, AGENT_MAX_PARTS) ? report.parts : 0);
    const drift: DriftBase = !recorded ? { parts: null, count, countOnly: 'BASE_UNRECORDED' }
      : sizeChanged ? { parts: scaleParts(recorded, before!, size), count, countOnly: null, scaled: true } : { parts: recorded, count, countOnly: null };

    const plan = await this.photoPlanOf(run, claim);
    if (!('photos' in plan)) return plan.outcome;
    const content = this.overviewBlocks(plan.photos);
    // The base build's own previews (an earlier round's files under this run), when its report names the build.
    const wait = typeof report.wait === 'string' && waitMsOf(report.wait) !== null ? report.wait : null;
    const previews = wait !== null && int(report.build, 1, PHOTO_MODEL_SCULPT_MAX_BUILD) && int(report.tries, 1, 2);
    if (previews) {
      for (const view of PHOTO_MODEL_PREVIEW_VIEWS) {
        content.push({ type: 'text', text: `Current model render ${view}:` }, { type: 'image', ref: { kind: 'preview', build: report.build as number, wait: wait!, tries: report.tries as number, view, round: base.roundId } });
      }
    }
    const swatches = finishSwatchesOf(draft.swatches);
    // OC-27 `sc-4a`: the base's colour regions, given again with its swatches (an older base recorded none).
    const colourRegions = sc4a(run) ? finishColourRegionsOf(draft.colourRegions) : [];
    const evidence = evidenceOf(draft.evidence);
    const baseLibrary = isRecord(draft.library) ? draft.library : null;
    const basePicks = materialPicksOf(baseLibrary?.picks);
    // OC-21 B (`sc-3`): the exact colours of the product, the run's hint and the sentence (the sentence's outweigh the others).
    const hint = sc3(run) ? run.materialHint ?? null : null;
    // OC-25: newest words win. The product's and the hint's words; over them the base's own demands (FINISH may have set a
    // colour its program does not write; earlier revisions' sentences included), without a part an earlier revision released;
    // over that this sentence: its hexes, then its colour changes (lighter, darker, another colour or finish), which release the
    // part's demand so that neither the gate nor FINISH puts the earlier colour back.
    const inherited = Array.isArray(report.colours) ? report.colours.map(colourDemandOf).filter((demand): demand is ColourDemand => demand !== null) : [];
    const releasedBefore = Array.isArray(report.colourReleased) ? report.colourReleased.map(colourReleaseOf).filter((release): release is ColourRelease => release !== null) : [];
    const palette = sc3(run) ? revisionColours({
      words: colourDemandsOf([{ text: claim.product.name, source: 'product' }, { text: claim.product.category, source: 'product' }, { text: hint, source: 'hint' }]),
      inherited, released: releasedBefore, request, baseN: base.n,
    }) : { demands: [], released: [], changes: [] };
    const colours = palette.demands;
    const carried = palette.released.filter((release) => !palette.changes.includes(release));
    const colourText = [colours.length > 0 ? colourDemandsText(colours) : null, carried.length > 0 ? colourReleasedText(carried) : null, palette.changes.length > 0 ? colourChangesText(palette.changes) : null]
      .filter((text) => text !== null).join('\n');
    // OC-22 (`sc-3`): a sentence that asks for geometric precision runs this round on Opus high; the base's mirrored parts stay held.
    const precision = sc3(run) ? geometryPrecisionWords(request) : [];
    // A base part whose own check failed (its gate was bypassed) is not held again: the vendor accepted it as it is.
    const failedBefore = new Set(Array.isArray(report.symmetry) ? report.symmetry.flatMap((entry) => (isRecord(entry) && entry.ok === false && typeof entry.part === 'string' ? [entry.part] : [])) : []);
    const symmetric = sc3(run) ? partNamesOf(report.symmetric).filter((name) => !failedBefore.has(name)) : [];
    const texts = revisionOpeningTexts({
      ...(precision.length > 0 ? { precision: true } : {}),
      product: { name: claim.product.name, category: claim.product.category, ...size }, baseN: base.n, previousSize: sizeChanged ? before : null, previews, language, source,
      parts: drift.parts, summary: typeof draft.summary === 'string' ? draft.summary : '',
      swatches: swatches.map((swatch) => ({ material: swatch.material, photo: swatch.photo, x0: swatch.x0, y0: swatch.y0, x1: swatch.x1, y1: swatch.y1, width_mm: swatch.widthMm })),
      evidence, request, sc2: sc2(run), ...(sc3(run) ? { hint, colours: colourText.length > 0 ? colourText : null } : {}),
      ...(sc4a(run) ? { colourRegions: colourRegions.map((region) => ({ ...region })) } : {}),
    });
    for (const text of texts) content.push({ type: 'text', text });
    // OC-21c (`sc-3`): the materials this revision holds to the swatch size rule.
    const held = sc3(run) ? revisionHeldMaterials(request, recorded ?? [], swatches, report.finish, plan.photos.map((index) => claim.set.frames[index] ?? { width: 0, height: 0 })) : [];
    this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} revises version ${base.n} (tier ${draft.tier}${precision.length > 0 ? `, on Opus high for precision [${precision.join(',')}]` : ''}, ${language}, `
      + `baseline ${drift.countOnly ?? `${drift.count} parts`}).`);
    return this.open(run, claim, {
      photos: plan.photos, shas: plan.shas, size, content, tier: draft.tier,
      revision: {
        baseVersionId: base.id, baseN: base.n, authorId: row.createdById, drift, swatches, ...(held.length > 0 ? { held } : {}), ...(precision.length > 0 ? { precision } : {}),
        ...(symmetric.length > 0 ? { symmetric } : {}), ...(colourRegions.length > 0 ? { colourRegions } : {}),
        ...(basePicks.length > 0 ? { picks: basePicks } : {}),
      },
      // OC-30 step 2: a revision picks from its base's release (a base without picks has none, and its round selects none).
      library: baseLibrary && typeof baseLibrary.version === 'string' ? baseLibrary.version : null,
      colours, colourReleases: palette.released,
      // OC-27 step 1: a revision keeps its base's finish version (an approved f1 version keeps its colour and grain).
      // OC-27 §5.0i: an f3 base keeps f3.
      finishVersion: (isRecord(report.finish) ? laterFinishOf(report.finish.version) : null) ?? 'f1',
    });
  }

  // ----------------------------------------------------------------------------------------------------------- CLASSIFY

  /**
   * Part A3 (spec §5.5): the classifier. One `capture-precheck` call (Haiku, the pre-check's model setting) through
   * `generate`, under the plain vendor lease and the run's operation id (so its ledger row is in the round's sum and the
   * product's), in the order of every paid call: the yield rule, the look-ahead, the set and the consent, the note. Its answer
   * and the code rules set `work.tier`. Any failure but a busy lease, a ledger ceiling or this process stopping means MODERATE:
   * the classifier never fails a round.
   */
  private async classify(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    const work = detailedWorkOf(run.work);
    if (!work) return this.host.fail(run, 'INTERNAL');
    // Classified already (a lost advance): nothing is asked twice.
    // OC-30 step 6: a claim that ended while the masks were made: the paid answer stands, the round goes on without them.
    if (work.tier) return this.advance(run, 'AGENT', { ...work, ...(work.perception?.state === 'asked' ? { perception: { ...work.perception, state: 'off' as const, code: 'INTERRUPTED' as const } } : {}) }, guardOf(work));
    const choose = (tier: AgentTierName, classification: AgentClassification): Promise<AgentStepResult> => {
      // A classifier that keeps failing must be visible: the default is a warning.
      this.host.log[classification.by === 'DEFAULT' ? 'warn' : 'log'](`Photo model: run ${run.id} round ${run.round.id} tier ${tier} (${classification.by}${classification.code ? ` ${classification.code}` : ''}; features [${classification.features.join(',')}]).`);
      return this.advance(run, 'AGENT', { ...work, tier, classification }, guardOf(work));
    };
    const byDefault = (code: string): Promise<AgentStepResult> => choose(AGENT_DEFAULT_TIER, { by: 'DEFAULT', answered: null, features: [], code });

    const yielded = await this.yieldIfDue(run, claim);
    if (yielded) return yielded;
    const waiting = await this.lookAhead(run, 'capture-precheck', AGENT_CLASSIFIER_MAX_TOKENS);
    if (waiting) return waiting;
    // The set and the consent before any photo is read for the call (and once more in the note, right before it).
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return ended;
    const frames = await this.framesOf(run, claim);
    if (!Array.isArray(frames)) return frames;
    // OC-30 step 6 (`sc-5f`): boxes are asked for only while the mask service answers; otherwise the call is `sc-5e`'s, byte for byte.
    const masks = PHOTO_MODEL_PERCEPTION_VERSIONS.includes(run.promptVersion) ? this.host.perception : undefined;
    const ready = masks && work.perception?.state !== 'off' ? await masks.ready() : false;
    if (masks && !ready && !work.perception) {
      this.host.log.warn(`Photo model: run ${run.id}: the product-mask service does not answer; the round runs without masks.`);
      work.perception = { state: 'off', code: 'NOT_READY', photos: [], crops: [], told: [] };
    }
    const images: { index: number; jpegOrPng: Buffer }[] = [];
    const shown = new Map<number, PhotoSize>();
    try {
      for (const index of classifierPhotos(work.photoPlan.photos.length).map((position) => work.photoPlan.photos[position]!)) {
        images.push({ index, jpegOrPng: await overviewPhoto(frames[index]!, claim.set.frames[index], AGENT_CLASSIFIER_EDGE) });
        if (ready) shown.set(index, await imageSize(images.at(-1)!.jpegOrPng));
      }
    } catch {
      return byDefault('INPUTS_UNREADABLE');
    }
    const product = { name: claim.product.name, category: claim.product.category, ...work.size };
    const message = classifierMessage(images, product);

    // The vendor's plain lease first: a busy lease (the vendor's own pre-check) is the 60 s uncounted release, and nothing is
    // counted for it. Only a held lease is followed by the note and the call (the lease is passed to `generate`).
    const busy = (code: string, retryAfterSeconds?: number) => {
      const effect = detailedAiFailureEffect(code as AiError['code'], { cutOffs: 0, transients: 0, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) });
      return effect.kind === 'RELEASE' && !effect.transient ? effect : null;
    };
    let lease: AiLease;
    try {
      lease = await this.host.ai.acquireVendorLease(run.vendorId!);
    } catch (error) {
      const code = error instanceof AiError ? error.code : 'INTERNAL';
      const release = error instanceof AiError ? busy(code, error.retryAfterSeconds) : null;
      if (release) return (await this.host.store.release(run, { afterMs: release.afterMs, countAttempt: false, code })) ? 'delayed' : 'lost';
      return byDefault(code);
    }
    /** A classifier call that failed: what the round does now. */
    const failed = async (error: unknown): Promise<AgentStepResult> => {
      if (!(error instanceof AiError)) {
        this.host.log.warn(`Photo model: the classifier of run ${run.id} failed outside the client: ${(error as Error)?.name ?? 'error'}`);
        return await byDefault('INTERNAL');
      }
      if (this.host.stopped() && error.code === 'AI_ABORTED') return (await this.host.store.release(run, { afterMs: 1000, countAttempt: false, code: error.code })) ? 'delayed' : 'lost';
      // OC-30 step 0 (`sc-4f`, S0.2.1): a call the model never answered is not counted.
      if (sc4f(run) && notAnsweredByModel(error.code)) return await this.notAnswered(run, work, error, () => byDefault(error.code));
      const effect = detailedAiFailureEffect(error.code, { cutOffs: 0, transients: 0, ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) });
      // A ledger ceiling waits as for any call; a lease lost during the call (or a rate limit) is the 60 s uncounted release.
      if (effect.kind === 'WAIT_BUDGET') return await this.waitForBudget(run, 'capture-precheck', AGENT_CLASSIFIER_MAX_TOKENS);
      if (effect.kind === 'RELEASE' && !effect.transient) return (await this.host.store.release(run, { afterMs: effect.afterMs, countAttempt: false, code: error.code })) ? 'delayed' : 'lost';
      return await byDefault(error.code);
    };
    let answer: AgentClassifierAnswer;
    let boxes: PerceptionPhoto[] = [];
    try {
      // The note is the classifier's too (one of the round's calls), against the default tier's budget and the largest call cap.
      const noted = await this.note(run, claim, work, { ...AGENT_TIERS[AGENT_DEFAULT_TIER], callCap: AGENT_TIERS.COMPLEX.callCap });
      if ('outcome' in noted) return noted.outcome;
      if ('stop' in noted) return await byDefault(noted.stop);
      run = noted.run;

      // The call with boxes; one the model cut off or misshaped is asked again as today's, so that boxes never cost the tier.
      let plain: AgentClassifierAnswer | null = null;
      if (ready) {
        const asked = await this.classifyWithBoxes(run, claim, classifierMessage(images.map((image) => ({ ...image, size: shown.get(image.index)! })), product), lease);
        if ('answer' in asked) {
          plain = asked.answer;
          boxes = classifierBoxesOf(asked.answer.boxes, shown, this.photoSizes(claim, work));
        } else if (asked.again) {
          // Kept before the second call, so that a claim that starts over makes only that one.
          work.perception = { state: 'off', code: 'NO_BOXES', photos: [], crops: [], told: [] };
          if (!(await this.twice(() => this.host.store.saveWork(run, { ...work }, { expect: guardOf(work) })))) return 'lost';
          run = { ...run, work: { ...work } };
          const again = await this.note(run, claim, work, { ...AGENT_TIERS[AGENT_DEFAULT_TIER], callCap: AGENT_TIERS.COMPLEX.callCap });
          if ('outcome' in again) return again.outcome;
          if ('stop' in again) return await byDefault(again.stop);
          run = again.run;
        } else return await failed(asked.error);
      }

      if (!plain) claim.agent!.paidCalls += 1;
      if (plain) answer = plain;
      else try {
        const result = await this.host.ai.generate<AgentClassifierAnswer>({
          feature: 'capture-precheck', vendorId: run.vendorId!, operationId: run.operationId, systemPrefix: AGENT_CLASSIFIER_SYSTEM,
          schema: AGENT_CLASSIFIER_SCHEMA as Record<string, unknown>, messages: [message], effort: 'low', maxTokens: AGENT_CLASSIFIER_MAX_TOKENS,
          timeoutMs: classifierTimeoutMs(this.host.aiLeaseTtlSeconds()), signal: this.host.signal, lease,
          // An answer that does not read is an invalid one: the client books it as such and throws AI_INVALID_OUTPUT.
          parse: (json) => classifierAnswerOf(json) ?? (undefined as unknown as AgentClassifierAnswer),
        });
        answer = result.data;
      } catch (error) {
        return await failed(error);
      }
    } finally {
      await lease.release();
    }
    const classification: AgentClassification = { by: 'CLASSIFIER', answered: answer.tier, features: answer.features, code: null };
    return ready && !work.perception ? this.perceive(run, claim, { ...work, tier: tierFromClassifier(answer), classification }, boxes) : choose(tierFromClassifier(answer), classification);
  }

  /** OC-30 step 6: the classifier's call with boxes. `again`: the answer was cut off, misshaped or refused, which the new text may have caused, so today's call is made after it. */
  private async classifyWithBoxes(run: ClaimedRun, claim: C, message: AiInputMessage, lease: AiLease): Promise<{ answer: AgentClassifierAnswer & { boxes: unknown } } | { again: boolean; error: unknown }> {
    claim.agent!.paidCalls += 1;
    try {
      const result = await this.host.ai.generate<AgentClassifierAnswer & { boxes: unknown }>({
        feature: 'capture-precheck', vendorId: run.vendorId!, operationId: run.operationId, systemPrefix: AGENT_CLASSIFIER_BOXES_SYSTEM,
        schema: AGENT_CLASSIFIER_BOXES_SCHEMA as Record<string, unknown>, messages: [message], effort: 'low', maxTokens: AGENT_CLASSIFIER_MAX_TOKENS,
        timeoutMs: classifierTimeoutMs(this.host.aiLeaseTtlSeconds()), signal: this.host.signal, lease,
        parse: (json) => classifierBoxesAnswerOf(json) ?? (undefined as unknown as AgentClassifierAnswer & { boxes: unknown }),
      });
      return { answer: result.data };
    } catch (error) {
      return { again: error instanceof AiError && ['AI_INVALID_OUTPUT', 'AI_MAX_TOKENS', 'AI_REFUSAL', 'AI_REQUEST_INVALID', 'AI_PROVIDER_REQUEST', 'AI_INPUT_TOO_LARGE'].includes(error.code), error };
    }
  }

  /**
   * OC-30 step 6 (S6.4): the masks of the classifier's boxes and the product crops of the first message, outside the vendor's lease.
   * The paid answer and the boxes are kept first; whatever fails after that leaves the round as it is without masks. The first
   * message is written once more as seq 1, before anything was sent from it.
   */
  private async perceive(run: ClaimedRun, claim: C, work: DetailedWork & { tier: AgentTierName }, boxes: PerceptionPhoto[]): Promise<AgentStepResult> {
    const asked: DetailedWork = { ...work, perception: { state: 'asked', code: null, photos: boxes, crops: [], told: [] } };
    this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} tier ${work.tier} (CLASSIFIER; features [${work.classification?.features.join(',') ?? ''}]; ${boxes.length} product boxes).`);
    const without = (code: PerceptionOff): Promise<AgentStepResult> => this.advance(run, 'AGENT', { ...asked, perception: { ...asked.perception!, state: 'off', code } }, guardOf(work));
    if (boxes.length === 0) return without('NO_BOXES');
    // The paid answer: written twice if the statement itself fails, as `advance` does.
    if (!(await this.twice(() => this.host.store.saveWork(run, { ...asked }, { expect: guardOf(work) })))) return 'lost';
    const made = await this.makeMasks(run, claim, asked, boxes.map((entry) => entry.photo));
    if ('outcome' in made) return made.outcome;
    if (made.results.length === 0) return without(made.failed ?? 'UNAVAILABLE');
    const photos = boxes.map((entry) => {
      const result = made.results.find((candidate) => candidate.mask.photo === entry.photo);
      return result ? { ...entry, mask: result.numbers } : entry;
    });
    const perception: PerceptionWork = { state: 'on', code: made.failed, photos, crops: [], told: [] };
    const cropped = await this.withProductCrops(run, claim, asked, photos).catch(() => null);
    this.host.log.log(`Photo model: run ${run.id}: ${made.results.length} of ${boxes.length} product masks, ${photos.filter(maskUsable).length} usable, ${cropped?.crops.length ?? 0} crops${made.failed ? ` (${made.failed})` : ''}.`);
    return this.advance(run, 'AGENT', { ...asked, ...(cropped ? { seq: cropped.seq, transcriptSha: cropped.sha256, after: cropped.after } : {}), perception: { ...perception, crops: cropped?.crops ?? [] } }, guardOf(work));
  }

  /** Masks of these photos, kept for the claim. The set and the consent are held once more right before a photo is sent. */
  private async makeMasks(run: ClaimedRun, claim: C, work: DetailedWork, photos: readonly number[]): Promise<{ results: PerceptionResult[]; failed: PerceptionOff | null } | { outcome: PhotoModelRowOutcome }> {
    if (this.host.stopped()) return { outcome: await this.host.shutdown(run) };
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return { outcome: ended };
    const frames = await this.framesOf(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    const sizes = this.photoSizes(claim, work);
    const wanted = (work.perception?.photos ?? []).filter((entry) => photos.includes(entry.photo) && frames[entry.photo] && sizes[entry.photo]);
    const made = await this.host.perception!.masks(wanted.map((entry) => ({ photo: entry.photo, image: frames[entry.photo]!, box: entry.box, size: sizes[entry.photo]! })));
    if (this.host.stopped()) return { outcome: await this.host.shutdown(run) };
    const kept = (claim.agent!.masks ??= new Map());
    for (const result of made.results) kept.set(result.mask.photo, result.mask);
    if (made.failed) this.host.log.warn(`Photo model: run ${run.id}: the product-mask service failed (${made.failed}); ${made.results.length} of ${wanted.length} masks.`);
    return made;
  }

  /**
   * The first message with up to three product crops between the overviews and the text, stored as seq 1; null when there is none to
   * send, they do not fit beside the overviews, or the object cannot be written (the message stays as it is). The crops are zooms by
   * reference (numbers and a sha), so every later call re-makes the same bytes; the overviews are all still there.
   */
  private async withProductCrops(run: ClaimedRun, claim: C, work: DetailedWork, photos: readonly PerceptionPhoto[]): Promise<{ seq: number; sha256: string; after: PhotoModelTranscriptAfter; crops: number[] } | null> {
    const sizes = this.photoSizes(claim, work);
    const wanted = cropsWorthSending(photos, sizes, closeUpPhotos(this.photoSlots(claim, work)), (size) => overviewScale(size, work.photoPlan.edge), zoomScale);
    const frames = claim.agent!.frames;
    if (wanted.length === 0 || !frames) return null;
    const loaded = await this.get(run, photoModelTranscriptKey(run.id, run.round.id, work.seq, work.after));
    const transcript = typeof loaded === 'string' ? null : decodeTranscript(loaded, { seq: work.seq, sha256: work.transcriptSha });
    const first = transcript?.messages.length === 1 ? transcript.messages[0]! : null;
    const last = first?.role === 'user' ? first.content.findIndex((block) => block.type === 'image' && block.fixed) : -1;
    if (!first || first.role !== 'user' || last < 0) return null;
    // PREPARE's bound on the overviews holds for the overviews and the crops together.
    let chars = 0;
    for (const index of work.photoPlan.photos) chars += Math.ceil((await overviewPhoto(frames[index]!, claim.set.frames[index], work.photoPlan.edge, sc2(run))).length / 3) * 4;
    const blocks: StoredUserBlock[] = [];
    const crops: number[] = [];
    for (const photo of wanted) {
      const [x0, y0, x1, y1] = photos.find((entry) => entry.photo === photo)!.mask!.crop;
      const zoom = await zoomImage(frames[photo]!, sizes[photo]!, { photo, x0, y0, x1, y1 }).catch(() => null);
      if (!zoom) continue;
      chars += Math.ceil(zoom.jpeg.length / 3) * 4;
      if (chars > AI_CAPTURE_IMAGE_DATA_CHARS / 2) break;
      blocks.push({ type: 'text', text: SC5F_TEXT.crop(zoom.text) }, { type: 'image', ref: { kind: 'zoom', photo, x0, y0, x1, y1, sha: zoom.sha256 } });
      crops.push(photo);
    }
    if (crops.length === 0) return null;
    // The one fixed cache breakpoint moves behind the crops.
    const overviews = first.content.slice(0, last + 1).map((block): StoredUserBlock => (block.type === 'image' ? { type: 'image', ref: block.ref } : block));
    const end = blocks.at(-1)!;
    if (end.type === 'image') end.fixed = true;
    const next: Transcript = { v: TRANSCRIPT_VERSION, seq: work.seq + 1, messages: [{ role: 'user', content: [...overviews, ...blocks, ...first.content.slice(last + 1)] }] };
    const written = await this.writeQuietly(run, claim, next, TRANSCRIPT_WORDS.crops);
    return written ? { seq: next.seq, ...written, crops } : null;
  }

  /** OC-30 step 6: the masks that may doubt these regions; a failure turns the masks off for the rest of the round (`off`). */
  private async regionMasks(run: ClaimedRun, claim: C, work: DetailedWork, regions: readonly FinishColourRegion[]): Promise<{ masks: PhotoMask[]; off: PerceptionOff | null } | { outcome: PhotoModelRowOutcome }> {
    const perception = work.perception;
    if (perception?.state !== 'on' || !this.host.perception) return { masks: [], off: null };
    const usable = perception.photos.filter((entry) => maskUsable(entry) && regions.some((region) => region.photo === entry.photo)).map((entry) => entry.photo);
    const missing = usable.filter((photo) => !claim.agent!.masks?.has(photo));
    let off: PerceptionOff | null = null;
    if (missing.length > 0) {
      const made = await this.makeMasks(run, claim, work, missing);
      if ('outcome' in made) return made;
      // A mask that now reads otherwise than the one the box was kept for is not used.
      for (const result of made.results) if (result.numbers.ambiguous) claim.agent!.masks!.delete(result.mask.photo);
      off = made.failed;
    }
    return { masks: off ? [] : usable.flatMap((photo) => claim.agent!.masks?.get(photo) ?? []), off };
  }

  // -------------------------------------------------------------------------------------------------------------- AGENT

  private async agent(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    const work = detailedWorkOf(run.work);
    const tier = work ? agentTierOf(run, work) : null;
    const size = work?.size;
    if (!work || !tier || !size) return this.host.fail(run, 'INTERNAL');
    // A finish decided at a build's or the reviewer's step (spec §17 item 38): it goes to FINISH from here.
    if (work.forceFinish) return this.finishOrFail(run, work, work.forceFinish, work.forceFinish);
    const yielded = await this.yieldIfDue(run, claim);
    if (yielded) return yielded;
    const loaded = await this.loadTranscript(run, work.seq, work.transcriptSha, work.after, null);
    if ('outcome' in loaded) return loaded.outcome;
    const uses = pendingToolUses(loaded.transcript);
    return uses === null ? this.agentCall(run, claim, work, controlled(run) ? cutOffTier(tier, work.cutOffs) : tier, loaded.transcript) : this.agentTools(run, claim, work, tier, size, loaded.transcript, uses);
  }

  /** The conversation ends with a user message: one paid call, its answer committed before any tool runs. */
  private async agentCall(run: ClaimedRun, claim: C, startWork: DetailedWork, rowTier: AgentTier, startTranscript: Transcript): Promise<AgentStepResult> {
    let work = startWork;
    let transcript = startTranscript;
    const spec = this.host.formaSpec();
    if (!spec) return this.host.fail(run, 'SCULPT_UNAVAILABLE');
    // OC-27 D1: the look-ahead, which may make a long call at today's limits (`fitCall`); every use below is this row.
    // OC-29 D (lean): priced at the previous prompt plus headroom (`leanLookAheadTokens`), not the ceiling.
    const fitted = await this.fitCall(run, 'capture-build', rowTier, agentLookAhead(run, work), this.finishInstead(run, work));
    if ('outcome' in fitted) return fitted.outcome;
    const tier = fitted.tier;

    // Spec §5.2: old images go before the request would cross a limit. A pruned conversation is a new transcript seq.
    // OC-29 A1 (`sc-4c`): never; the conversation is append-only (`agentContextAction`).
    // OC-31: only runs recorded with a version before `sc-4c` still prune (no new run gets one); the 5.6 models refuse a
    // conversation edited under its thinking, so from the first prune on the round's calls say `dropBoundThinking`.
    let pruned = false;
    const appendOnly = sc4c(run);
    const prune = agentContextAction(appendOnly, work.promptTokens, imageCount(transcript.messages)) === 'prune';
    const tokensOver = prune && work.promptTokens > AGENT_PRUNE_ABOVE_TOKENS ? Math.ceil((work.promptTokens - AGENT_PRUNE_TO_TOKENS) / PRUNED_IMAGE_TOKENS) : 0;
    const imagesOver = prune && imageCount(transcript.messages) > AGENT_PRUNE_ABOVE_IMAGES ? imageCount(transcript.messages) - AGENT_PRUNE_TO_IMAGES : 0;
    let messages = transcript.messages;
    // OC-27 `sc-4b` review of step 2: superseded build sources are no longer replaced by stubs (`pruneBuildSources`, not called).
    // An edit of an earlier assistant turn invalidates every later thinking block, which the provider refuses (HTTP 400) on an
    // account it holds to its history check; with the helper prelude a build's source is short (the demo chair: 1.7 KB).
    if (Math.max(tokensOver, imagesOver) > 0) {
      const result = pruneImages(messages, Math.max(tokensOver, imagesOver));
      if (result.removed > 0) {
        messages = result.messages;
        pruned = true;
      }
    }
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return ended;
    let resolved: Awaited<ReturnType<typeof resolveMessages>>;
    const imageLimits = roundImageLimits(run.promptVersion, transcript.messages);
    for (;;) {
      const attempt = await this.resolve(run, claim, work, messages);
      if ('outcome' in attempt) return attempt.outcome;
      resolved = attempt;
      if (attempt.imageDataChars <= imageLimits.maxChars) break;
      // OC-29 E (lean): a build phase's seed the request limits refuse goes back to the Opus conversation instead.
      if (this.firstBuildPhaseCall(run, work, transcript)) return this.undoBuildPhase(run, claim, work, 'AI_INPUT_TOO_LARGE');
      // OC-29 A1 (`sc-4c`): too much image data is never pruned away; the round finishes with its last passing build.
      if (appendOnly) return this.finishOrFail(run, work, 'AI_INPUT_TOO_LARGE', 'AI_INPUT_TOO_LARGE');
      const result = pruneImages(messages, 8);
      // Nothing left to take out and still too large: the round ends as for too large an input.
      if (result.removed === 0) return this.finishOrFail(run, work, 'AI_INPUT_TOO_LARGE', 'AI_INPUT_TOO_LARGE');
      messages = result.messages;
      pruned = true;
    }
    if (pruned) {
      transcript = { v: TRANSCRIPT_VERSION, seq: transcript.seq + 1, messages };
      const written = await this.writeTranscript(run, claim, transcript, TRANSCRIPT_WORDS.prune, null);
      if ('outcome' in written) return written.outcome;
      const next: DetailedWork = { ...work, seq: transcript.seq, transcriptSha: written.sha256, after: written.after, promptTokens: 0, dropThinking: true };
      if (!(await this.host.store.saveWork(run, { ...next }, { expect: guardOf(work) }))) return 'lost';
      work = next;
      run = { ...run, work: { ...next } };
    }
    if (!toolResultsComplete(transcript.messages)) return this.host.fail(run, 'INTERNAL');
    if (!withinConverseLimits(resolved.messages, resolved.images, imageLimits.maxImages)) {
      if (this.firstBuildPhaseCall(run, work, transcript)) return this.undoBuildPhase(run, claim, work, 'AI_INPUT_TOO_LARGE');
      return this.finishOrFail(run, work, 'AI_INPUT_TOO_LARGE', 'AI_INPUT_TOO_LARGE');
    }

    const sizes = this.photoSizes(claim, work);
    // OC-39: a first round's owed review may have passed the budget; what was kept back for acting on it and finishing is still the agent's.
    const owed = controlled(run) && !work.revision && work.checksUsed === 1 && (work.control?.review?.turns ?? 0) > 0;
    const noted = await this.note(run, claim, work, owed ? { ...tier, budgetMicroUsd: tier.budgetMicroUsd + REVIEW_OWED_OVER_MICRO_USD } : tier);
    if ('outcome' in noted) return noted.outcome;
    if ('stop' in noted) return this.finishOrFail(run, work, noted.stop, noted.stop === 'PRODUCT_CAPPED' ? 'PRODUCT_CAPPED' : 'DRAFT_UNUSABLE');
    run = noted.run;

    // Counted for the yield rule when it is sent: a call that fails was a call all the same.
    claim.agent!.paidCalls += 1;
    let result: AiConverseResult;
    try {
      const system = agentSystemPrompt(spec, sizes, work.photoPlan.edge, sc2(run), sc3(run), work.revision !== undefined, sc3(run) ? this.photoSlots(claim, work) : [], sc4b(run), sc4c(run), leanRules(run, work), materialSelection(run, work), controlled(run), photoViews(run));
      result = await this.converse(run, 'capture-build', tier, system, agentTools(toolChecks(work, run), work.revision !== undefined, sc2(run), sc3(run), sc4a(run), sc4b(run), sc4c(run), leanRules(run, work), sc4d(run), sc4e(run), sc4f(run), materialSelection(run, work), PHOTO_MODEL_GRAIN_WORD_VERSIONS.includes(run.promptVersion), controlled(run)), resolved.messages,
        appendOnly ? AGENT_SC4C_MAX_PROMPT_TOKENS : undefined, undefined, work.dropThinking, imageLimits);
    } catch (error) {
      if (error instanceof AiPrefixMismatchError && !work.dropThinking) return this.dropThinking(run, work, 'agent');
      const fallback = await this.leanFallback(run, claim, work, transcript, error);
      if (fallback) return fallback;
      return this.afterFailedAgentCall(run, work, tier, transcript, error);
    }
    // An answer without a block cannot be stored or sent back: it is a misshapen answer (billed), as the table has it.
    if (result.content.length === 0) return this.afterFailedAgentCall(run, work, tier, transcript, new AiError('AI_INVALID_OUTPUT'));
    const uses = result.content.flatMap((block) => (block.type === 'tool_use' ? [String(block.name)] : []));
    const entry = this.callEntry('agent', tier, result, uses);
    this.logCall(run, entry, transcript.seq + 1);
    const answered = nextTranscript(transcript, { role: 'assistant', content: result.content });
    const written = await this.writeTranscript(run, claim, answered, null, result.callId);
    if ('outcome' in written) return written.outcome;
    const next: DetailedWork = {
      ...work, seq: answered.seq, transcriptSha: written.sha256, after: written.after, calls: [...work.calls, entry].slice(-64),
      promptTokens: result.usage.inputTokens + result.usage.cacheReadTokens + result.usage.cacheWriteTokens,
      ...(appendOnly ? { imageChars: resolved.imageDataChars } : {}),
      // OC-38 (`sc-5g`): cut-off answers are counted in a row.
      ...(controlled(run) ? { cutOffs: 0 } : {}),
    };
    // The paid answer is kept by one statement; should the statement itself fail it is tried once more.
    if (!(await this.twice(() => this.host.store.saveWork(run, { ...next }, { freshAttempts: true, expect: guardOf(work) })))) return 'lost';
    return { next: { ...run, attempts: 0, work: { ...next } } };
  }

  /** The conversation ends with the agent's answer: its tools, or the line that tells it to go on. */
  private async agentTools(run: ClaimedRun, claim: C, work: DetailedWork, tier: AgentTier, size: { width: number; depth: number; height: number }, transcript: Transcript, uses: ToolUse[]): Promise<AgentStepResult> {
    if (uses.length === 0) {
      // F0: an answer without a tool use is told to go on. Two in a row end the loop with what it has.
      if (work.noToolTurns + 1 >= AGENT_MAX_NO_TOOL_TURNS) return this.finishOrFail(run, work, 'NO_TOOL_USE', 'DRAFT_UNUSABLE');
      return this.commitTurn(run, claim, work, transcript, [{ type: 'text', text: TEXT.continue }], TRANSCRIPT_WORDS.continue, { noToolTurns: work.noToolTurns + 1 }, 'AGENT', tier);
    }
    // Zooms run first, then at most one of build, check or finish, in that order; any other one is told so (spec §5.1).
    const major = (['build', 'check', 'finish'] as const).map((name) => uses.find((use) => use.name === name)).find((use) => use !== undefined) ?? null;
    const answered = new Map<string, StoredUserBlock>();
    let change: Partial<DetailedWork> = { noToolTurns: 0 };
    // OC-20 (`sc-3`): the mandatory steps. A measure of this turn is read first (a build in the same turn sees it); the gates
    // refuse within their bounds and never near the round's end (as the finish-time swatch refusals, spec §17 item 94).
    const gated = sc3(run);
    const firstRound = !work.revision;
    const nearEnd = toldToFinish(transcript) || work.budgetWarned === true || work.contextWarned === true || tier.callCap - run.roundCalls <= AGENT_FINISH_NOW_CALLS;
    // Architect review: a round that has used half its calls without a build is near its end for the gates too.
    const gateNearEnd = nearEnd || (firstBuildDue(work) && run.roundCalls >= tier.callCap * AGENT_GATE_NO_BUILD_SHARE);
    let gates: GateState = work.gates ?? emptyGates();
    const refuseLate = (gate: AgentGateName, late: boolean): boolean => {
      const decided = gateRefuses(gates, gate, gateNearEnd || late);
      gates = decided.state;
      return decided.refuse;
    };
    const refuse = (gate: AgentGateName): boolean => refuseLate(gate, false);
    const measureUse = gated && firstRound ? uses.find((use) => use.name === 'measure') : undefined;
    if (measureUse) {
      const read = parseMeasureInput(measureUse.input, this.measureContext(run, claim, work));
      // A rejected table counts against the measure gate's bound (its answer is the refusal). OC-29 B1 (`sc-4c`): an accepted
      // table clears the draft; a table refused for its content becomes it.
      if (read.table) {
        const { draft: _draft, ...rest } = gates;
        gates = { ...rest, table: read.table };
      } else {
        if (read.draft) gates = { ...gates, draft: read.draft };
        refuse('measure');
      }
    }
    if (major?.name === 'build') {
      const language = major.input.language;
      let code = major.input.code;
      // OC-39 (`sc-5g`): edits of the last program in place of a whole one; from here on the build is the program they make.
      let editError: string | null = null;
      if (controlled(run) && major.input.edits !== undefined && (typeof code !== 'string' || code.trim() === '')) {
        const base = await this.baseProgram(run, claim, work);
        if ('outcome' in base) return base.outcome;
        // The conversation ends with this very answer: what was sent before it.
        const last = programSent(transcript.messages.slice(0, -1), base.program);
        const made = last === null ? { error: 'There is no program to edit yet; send the whole program in code.' }
          : last.language !== language ? { error: `The last program is ${last.language}; edits keep its language.` } : applyBuildEdits(last.source, major.input.edits);
        if ('error' in made) editError = made.error;
        else code = made.code;
      }
      let refusal: string | null = null;
      let unfitted: string | null = null;
      // OC-27 `sc-4b`: a build never comes with measure: the table is read (answered below), the build is not run. Review of step 2:
      // counted under its own bounded gate (`measureBuild`), and let through (the build runs with the table, as before `sc-4b`)
      // near the round's end, or past half the round's calls without a passing build.
      const lateNoPass = !work.lastPassing && run.roundCalls >= tier.callCap * AGENT_GATE_NO_BUILD_SHARE;
      if (measureUse && sc4b(run) && refuseLate('measureBuild', lateNoPass)) answered.set(major.id, errorResult(major.id, SC4B_TEXT.measureWithBuild));
      else if (editError !== null) answered.set(major.id, errorResult(major.id, editError));
      else if (!isLanguage(language) || typeof code !== 'string' || code.trim() === '') answered.set(major.id, errorResult(major.id, 'build needs language ("python" or "forma") and code (a string).'));
      else if (Buffer.byteLength(code, 'utf8') > BUILD_CODE_MAX_BYTES[language]) answered.set(major.id, errorResult(major.id, `The ${language} code is longer than ${BUILD_CODE_MAX_BYTES[language] / 1024} KiB; make it shorter.`));
      else if (work.builds >= PHOTO_MODEL_SCULPT_MAX_BUILD) answered.set(major.id, errorResult(major.id, TEXT.noBuildsLeft));
      else {
        if (gated) {
          // C5: a forma script without millimetres is refused before the worker's round trip. C2 and C3: the first build of a
          // first round. C8: a review listed differences; a zoom in a later turn before the build that applies them. Only zooms
          // of earlier turns count: the agent has not seen this turn's crops when it writes the build.
          const gap = firstRound && firstBuildDue(work) ? coverageGap(gates.zooms, tier.minZooms, work.photoPlan.photos.length) : null;
          // OC-21 A4: a first round's script that scales coordinates to reach the declared size (a revision edits the base's program as it is).
          const stretch = firstRound ? stretchInSource(code) : null;
          if (language === 'forma' && !UNITS_MM.test(code) && refuse('units')) refusal = GATE_TEXT.unitsMm;
          else if (stretch && refuse('stretch')) refusal = GATE_TEXT.stretch(stretch);
          else if (gap && refuse('coverage')) refusal = gap;
          else if (firstRound && firstBuildDue(work) && !gates.table && refuse('measure')) refusal = GATE_TEXT.measureFirst;
          // OC-27 §5.0i (`sc-4f`): the first build is refused once while the front camera is not fitted (batch 1: 0 of 17 fitted;
          // the optional line was ignored), with the solve's own reason; a set without a front photo is never asked.
          else if (sc4f(run) && work.marksGate === true && firstRound && firstBuildDue(work) && gates.table && !gates.table.camera && (unfitted = this.frontUnfitted(claim, work, gates.table)) !== null && refuse('marks')) {
            refusal = SC4F_TEXT.marks(unfitted);
          }
          else if (gates.claims && gates.zooms.after < gates.claims.j && refuse('verify')) refusal = GATE_TEXT.verifyFirst(gates.claims.j, gates.claims.count);
        }
        // OC-33 (`sc-5g`): a program that prints no model runs once a round (it is paid for), and is refused after that.
        const calculation = controlled(run) && isCalculation(language, code);
        const control = work.control ?? newRunControl();
        if (calculation && !refusal && control.calculated && (control.calculatorRefused ?? 0) < CALCULATOR_REFUSALS_MAX) {
          refusal = SC5G_TEXT.calculatorRefused;
          change = { ...change, control: { ...control, calculatorRefused: (control.calculatorRefused ?? 0) + 1 } };
        }
        if (refusal) {
          answered.set(major.id, errorResult(major.id, refusal));
        } else {
          const responses = gated ? responsesOf(major.input) : null;
          const { calculatorRefused: _refused, ...kept } = control;
          const next: DetailedWork = { ...work, ...(gated ? { gates: { ...gates, ...(calculation ? {} : { claims: null }) } } : {}), ...(calculation ? { control: { ...kept, calculated: true as const } } : {}) };
          return this.startBuild(run, claim, next, major.id, language, code, responses, calculation);
        }
      }
    } else if (major?.name === 'check') {
      if (!work.lastBuilt) answered.set(major.id, textResult(major.id, TEXT.buildFirst));
      else if (work.checksUsed >= Math.min(tier.checks, PHOTO_MODEL_MAX_CHECK)) answered.set(major.id, textResult(major.id, TEXT.noChecksLeft));
      // OC-29 C (`sc-4c`): the one review is spent on a build that passed the loop's checks.
      else if (sc4c(run) && work.lastPassing?.build !== work.lastBuilt.build) answered.set(major.id, textResult(major.id, SC4C_COST_TEXT.checkPassing));
      // OC-33 (`sc-5g`): planned from the calls and the money left; not started when the round could not pay for it and still act on it.
      else if (controlled(run)) {
        const turns = await this.reviewPlan(run, work, tier);
        if (turns !== 0) return this.startCheck(run, claim, { ...work, gates }, size, major.id, work.lastBuilt, turns);
        const left = tier.callCap - run.roundCalls;
        this.host.log.log(`Photo model: run ${run.id} round ${run.round.id}: no review: the calls or the money left do not hold one.`);
        answered.set(major.id, textResult(major.id, left <= AGENT_FINISH_NOW_CALLS + 1 ? SC4F_TEXT.reviewNone(Math.max(0, left)) : SC5G_TEXT.reviewNoMoney));
        change = { ...change, reviewWaived: tier.callCap, control: { ...(work.control ?? newRunControl()), review: { turns: 0 } } };
      }
      // OC-27 §5.0i (`sc-4f`): no review without the calls for it and a rebuild (batch 1: M49's review cut, M60's not applied).
      // Architect review: a cap of 1 would be one call with no zoom and no "answer now" line: under 2 the review is waived.
      else if (sc4f(run) && reviewCapOf(run, tier) < reviewMinCalls(run, work)) {
        answered.set(major.id, textResult(major.id, SC4F_TEXT.reviewNone(Math.max(0, tier.callCap - run.roundCalls))));
        change = { ...change, reviewWaived: tier.callCap };
      } else return this.startCheck(run, claim, gated ? { ...work, gates } : work, size, major.id, work.lastBuilt);
    } else if (major?.name === 'finish') {
      if (!work.lastBuilt) answered.set(major.id, textResult(major.id, TEXT.buildFirst));
      else {
        const parsed = parseFinishInput(major.input, { colourRegions: sc4a(run), regionParts: PHOTO_MODEL_GRAIN_WORD_VERSIONS.includes(run.promptVersion), ...(controlled(run) ? { regionMaterials: AGENT_MAX_REGION_MATERIALS } : {}) });
        if ('error' in parsed) answered.set(major.id, errorResult(major.id, parsed.error));
        else {
          const build = await this.readBuild(run, work.lastBuilt, size);
          if ('outcome' in build) return build.outcome;
          const sizes = this.photoSizes(claim, work);
          // OC-27 `sc-4b`: the evidence, the table, the mirrored and tapered parts are matched on the parts as their pieces make them up.
          const view = 'missing' in build ? null : checkView(run, build.report, build.glb, gates.table);
          const failures = 'missing' in build || !view ? ['the last build is gone; build again']
            : [...build.geometry.failures, ...finishInputFailures(parsed.finish, view.report, sizes), ...this.revisionFailures(run, work, build.report, parsed.finish.changed)];
          // OC-27 decision (review of step 1, `sc-4a`): a colour region that does not read, names no material of the build or
          // lies outside its photo is left out (FINISH gets the others) and recorded; its material is told once (`regionMayRefuse`),
          // never near the round's end. Under `f2` the guard run below adds the regions its measurement refused.
          const regionCheck = 'missing' in build ? { kept: parsed.finish.colourRegions ?? [], dropped: [] } : colourRegionChecks(parsed.finish.colourRegions ?? [], build.report, sizes);
          const droppedRegions = [...(parsed.droppedRegions ?? []), ...regionCheck.dropped];
          const warned = work.swatchWarned ?? [];
          const regionTold: { text: string[]; keys: string[] } = { text: [], keys: [] };
          // OC-30 step 2: with material selection one gate asks about the materials (below), not a line per region.
          const selects = materialSelection(run, work);
          if (!nearEnd && !selects) {
            for (const material of [...new Set(droppedRegions.map((entry) => entry.material))]) {
              if (!regionMayRefuse(warned, material)) continue;
              const lines = droppedRegions.filter((entry) => entry.material === material)
                .map((entry) => colourRegionLine(material, entry.region, colourRegionReason(entry.code, entry.region?.photo ?? null, entry.region ? sizes[entry.region.photo] : undefined), sizes, work.photoPlan.edge));
              regionTold.text.push(...new Set(lines));
              regionTold.keys.push(regionKey(material), ...(material === null ? [] : [material]));
            }
          }
          // The texture fixes (§17, OC-18 C1 and C9): the swatches are checked at the finish call, so the agent can pick again:
          // a region read off the overview's own pixels, then the guards on this build's own colours (a revision's kept
          // swatch included). Each material is refused at most twice; then FINISH leaves its flat colour.
          // Never near the round's end (told to finish, the budget line, or the E4 calls left): a refusal there could cost
          // the agent's own finish (its summary, evidence and swatches) to a forced one; FINISH keeps the flat colour instead.
          let refused: { text: string[]; keys: string[]; sized?: boolean; regionText?: string[]; notes?: string[] } = { text: [], keys: [] };
          // OC-20 (`sc-3`): C7 a check on the last (or second-last) passing build while checks are left; C11 the model stands;
          // C2 evidence photos that were zoomed for their part; C9 a patterned material with no swatch (unless plain).
          if (failures.length === 0 && gated && !('missing' in build) && view) {
            const lines: string[] = [];
            // OC-33 (`sc-5g`): never for a review the round could not pay for.
            if (firstRound && this.needsCheck(work, tier) && (!controlled(run) || (await this.reviewPlan(run, work, tier)) !== 0) && refuse('checkFirst')) lines.push(GATE_TEXT.checkFirst);
            // C11: skipped in a revision that left what stands on the floor as the base had it.
            const baseParts = work.revision?.drift.parts ?? null;
            const unstable = baseParts && sameFloorParts(baseParts, build.report) ? null : stabilityCheck(build.report);
            if (unstable && refuse('stability')) lines.push(unstable);
            // OC-34 (`sc-5g`): any enlarged photo counts, whatever the zoom was called.
            const thin = !firstRound ? [] : controlled(run) ? evidenceUnseen(parsed.finish.evidence, view.report, gates.zooms.photos) : evidenceZoomGaps(parsed.finish.evidence, view.report, gates.zooms.parts);
            if (thin.length > 0 && refuse('evidence')) lines.push(GATE_TEXT.evidence(thin));
            // A material whose swatches the guards already refused was told it may keep its flat colour: it counts as plain.
            const warnedPlain = (work.swatchWarned ?? []).map((key) => key.replace(/^frame:/, ''));
            const bare = firstRound && !selects ? patternedWithoutSwatch(build.report.materials, parsed.finish.swatches, [...plainOf(major.input), ...warnedPlain]) : [];
            if (bare.length > 0 && refuse('noSwatch')) lines.push(GATE_TEXT.noSwatch(bare));
            // OC-21 A4: the build is the table's heights times one factor. OC-21 B: the vendor's exact colours.
            const k = firstRound && gates.table ? stretchAgainstTable(gates.table.parts, view.report) : null;
            if (k !== null && refuse('stretch')) lines.push(GATE_TEXT.stretchTable(k));
            const changes = this.colourChanges(work);
            const wrong = (work.colours && work.colours.length > 0) || changes.length > 0
              ? [...colourFailures(work.colours ?? [], build.report, glbMaterialColours(build.glb)), ...colourShiftFailures(changes, build.report, glbMaterialColours(build.glb))] : [];
            if (wrong.length > 0 && refuse('colour')) lines.push(GATE_TEXT.colour(wrong));
            // OC-22: the parts built from one mirrored half (the table's symmetric profiles; a revision's named and inherited ones).
            const declared = firstRound ? [] : symmetricOf(major.input);
            if (declared.length > 0) gates = { ...gates, symmetric: declared };
            const mirrored = symmetryDeltas(this.symmetricNames(work, gates), view.glb, view.report);
            if (mirrored && mirrored.lines.length > 0 && refuse('symmetry')) lines.push(GATE_TEXT.symmetry(mirrored.lines));
            // OC-23: the parts whose build lacks, reverses or misses the taper the table declares (first rounds: the table's).
            const tapered = firstRound && gates.table ? taperDeltas(gates.table.parts, view.glb, view.report) : null;
            if (tapered && tapered.lines.length > 0 && refuse('taper')) lines.push(GATE_TEXT.taper(tapered.lines));
            // OC-27 `sc-4b`: a rigid part inside a soft one (a revision: the parts it changed), within the gates' bounds.
            if (sc4b(run)) {
              const probe = this.embeddingOf(run, work.lastBuilt.build, build.glb, build.report, view.pieces);
              const drift = work.revision ? this.driftOf(run, work, build.report) : null;
              const changed = drift ? driftChangedParts(drift) : null;
              const held = probe?.checked ? probe.embedded.filter((found) => !changed || changed.has(found.part)) : [];
              if (held.length > 0 && refuse('embedding')) lines.push(SC4B_TEXT.embedded(held.map(embeddedLine)));
            }
            // OC-27 §5.0f (`sc-4c`, first rounds): a declared crown or rounded edge the finished build clearly lacks (read on
            // that build, `formHeld`), once, within the gates' bounds and never near the round's end.
            if (sc4c(run) && firstRound && gates.table) {
              const held = formHeld(work.buildLog.find((entry) => entry.build === work.lastBuilt!.build)?.forms);
              if (held.length > 0 && refuse('form')) lines.push(formHeldText(held));
            }
            failures.push(...lines);
          }
          // OC-30 step 2: only a print keeps a photo swatch; every other material gets the library's. A print's box that cannot be
          // used is said within the one refusal of the materials gate (below), not by the guards.
          const answers = selects && !('missing' in build) ? { ...(work.materialInput?.answers ?? {}), ...answeredFamilies(isRecord(major.input) ? major.input.plain : null, build.report.materials) } : {};
          if (selects) parsed.finish.swatches = parsed.finish.swatches.filter((swatch) => isPrintName(swatch.material) || isPrintName(answers[swatch.material] ?? ''));
          if (failures.length === 0 && sc2(run) && !nearEnd && 'glb' in build && build.glb && parsed.finish.swatches.length > 0) {
            const tried = await this.swatchRefusals(run, claim, work, build.glb, parsed.finish.swatches, build.report, regionCheck.kept, regionTold.keys);
            if ('outcome' in tried) return tried.outcome;
            refused = tried;
          }
          let picks: MaterialPick[] | null = null;
          if (selects && !('missing' in build) && build.glb) {
            change = { ...change, materialInput: { regions: regionCheck.kept, answers } };
            const picked = await this.pickLibrary(run, claim, work, build.glb, build.report, { regions: regionCheck.kept, answers }, parsed.finish.swatches);
            if ('outcome' in picked) return picked.outcome;
            picks = picked.picks;
            if (picked.off && work.perception) change = { ...change, perception: { ...work.perception, state: 'off', code: picked.off } };
            if (firstRound) {
              const asked = picks ? materialQuestions(picks, controlled(run) ? PICK_ASK_AREA : undefined) : { regions: [], families: [], alone: false, offProduct: [] };
              const others = failures.length > 0 || refused.text.length > 0 || (refused.regionText ?? []).length > 0;
              const closeUps = closeUpPhotos(this.photoSlots(claim, work));
              const boxes = [...new Map(parsed.finish.swatches.map((swatch) => [swatch.material, printSwatchFault(swatch, sizes, closeUps)] as const)).entries()].filter((entry): entry is [string, 'small' | 'large'] => entry[1] !== null);
              if (((asked.regions.length > 0 || asked.families.length > 0) && others) || asked.alone || boxes.length > 0 || asked.offProduct.length > 0) {
                // Never a turn of its own for a name; one for regions only when no material has a usable one, or for a print's box.
                if (refuse('materials')) {
                  const why = droppedRegions.map((entry) => colourRegionLine(entry.material, entry.region, colourRegionReason(entry.code, entry.region?.photo ?? null, entry.region ? sizes[entry.region.photo] : undefined, controlled(run) ? AGENT_MAX_REGION_MATERIALS : undefined), sizes, work.photoPlan.edge));
                  const read = (picks ?? []).flatMap((pick) => pick.regions.filter((row) => row.code !== 'ACCEPTED').map((row) => `${pick.material} on photo ${row.photo}: ${pickRegionReason(row.code, row.photo)}`));
                  if (asked.regions.length > 0) failures.push(SC4H_TEXT.region(asked.regions.map((pick) => pick.material), [...why, ...read]));
                  if (asked.families.length > 0) failures.push(SC4H_TEXT.family(asked.families.map((pick) => pick.material)));
                  failures.push(...boxes.map(([material, fault]) => SC4H_TEXT.swatchBox(material, fault === 'small')));
                  // OC-30 step 6: asked once; whatever the agent answers is believed from then on (`told`).
                  const doubted = asked.offProduct.slice(0, 4);
                  if (doubted.length > 0 && work.perception) {
                    failures.push(...doubted.map((pick) => SC5F_TEXT.offProduct(pick.material, [...new Set(pick.regions.filter((row) => row.code === 'ACCEPTED' && row.onMask !== undefined && row.onMask < PICK_ON_MASK_MIN).map((row) => row.photo))])));
                    change = { ...change, perception: { ...work.perception, told: [...new Set([...work.perception.told, ...doubted.map((pick) => pick.material)])] } };
                  }
                }
              }
            }
          }
          const regionText = [...regionTold.text, ...(refused.regionText ?? [])];
          if (failures.length === 0 && refused.text.length === 0 && regionText.length === 0) {
            const { build: number, wait, tries } = work.lastBuilt;
            const { colourRegions: _given, ...given } = parsed.finish;
            const regions = regionCheck.kept.length > 0 ? { colourRegions: regionCheck.kept } : {};
            const dropped = droppedRegions.length > 0 ? { droppedRegions } : {};
            return this.advance(run, 'FINISH', { ...work, ...(gated ? { gates } : {}), ...(change.materialInput ? { materialInput: change.materialInput } : {}), ...(change.perception ? { perception: change.perception } : {}), finish: { build: { build: number, wait, tries }, ...given, ...regions, ...dropped, ...(picks ? { picks } : {}), forced: null } }, guardOf(work));
          }
          // A material's swatch and colour region refused in one call count once against its two (`<material>`).
          const keys = [...new Set([...regionTold.keys, ...refused.keys])];
          if (keys.length > 0) change = { ...change, swatchWarned: [...(work.swatchWarned ?? []), ...keys].slice(-SWATCH_WARNED_MAX) };
          const regionPart = regionText.length > 0 ? `These colour regions cannot be used:\n- ${regionText.join('\n- ')}\n${COLOUR_REGION_ADVICE}` : null;
          answered.set(major.id, errorResult(major.id, failures.length > 0
            ? `Not finished. Fix these and call finish again:\n- ${[...failures, ...(selects ? refused.text : []), ...regionText].join('\n- ')}${regionText.length > 0 ? `\n${COLOUR_REGION_ADVICE}` : ''}`
            : [refused.text.length > 0 ? `Not finished. These swatches do not fit:\n- ${refused.text.join('\n- ')}\n${SWATCH_REFUSED_ADVICE}${refused.sized ? `\n${SWATCH_SIZE_ADVICE}` : ''}` : 'Not finished.', regionPart,
              refused.notes && refused.notes.length > 0 ? refused.notes.join('\n') : null]
              .filter((part): part is string => part !== null).join('\n')));
        }
      }
    }
    if (gated) change = { ...change, gates };
    const results = await this.turnResults(run, claim, work, uses, answered, transcript);
    if (!Array.isArray(results)) return results;
    // OC-33 (`sc-5g`): an agent that only asks for zooms it is refused does not run to the call cap.
    if (controlled(run)) {
      const refusedOnly = uses.every((use) => use.name === 'zoom') && results.every((block) => block.type === 'tool_result' && block.is_error === true);
      const stuck = refusedOnly ? (work.control?.stuck ?? 0) + 1 : 0;
      if (stuck >= STUCK_TURNS_MAX) return this.finishOrFail(run, work, 'NO_PROGRESS', 'DRAFT_UNUSABLE');
      const { stuck: _stuck, ...rest } = change.control ?? work.control ?? newRunControl();
      change = { ...change, control: stuck > 0 ? { ...rest, stuck } : rest };
    }
    return this.commitTurn(run, claim, work, transcript, results, uses[0]!.id, change, 'AGENT', tier);
  }

  /**
   * OC-20 C7.1: whether `finish` still needs a check: no check yet, or more than one passing build after the build the last
   * check reviewed. Never once the round's checks are used up (a SIMPLE round that checked build 1 and rebuilt can finish).
   */
  private needsCheck(work: DetailedWork, tier: AgentTier): boolean {
    if (work.checksUsed >= Math.min(tier.checks, PHOTO_MODEL_MAX_CHECK)) return false;
    if (work.reviewWaived !== undefined && work.reviewWaived === tier.callCap) return false;
    if (work.checksUsed === 0) return true;
    const checked = work.gates?.checkedBuild ?? 0;
    return work.buildLog.filter((entry) => entry.passed && entry.build > checked).length > 1;
  }

  /**
   * OC-27 §5.0i (`sc-4f`): why the accepted table has no front camera, or null when it has one or the set has no front photo
   * (then marks cannot give one). The same solve as `measure`'s (pure, 135-200 ms).
   */
  private frontUnfitted(claim: C, work: DetailedWork, table: MeasureTable): string | null {
    if (table.camera) return null;
    const views = photoFrameViewsOf(claim.set, work.photoPlan.photos);
    if (!views.some((view) => view.slot === 'FRONT')) return null;
    const marks = table.marks ?? [];
    if (marks.length === 0) return 'no marks given';
    const fit = frontCameraOf(marks, views, this.photoSizes(claim, work), { W: work.size.width * 1000, D: work.size.depth * 1000, H: work.size.height * 1000 });
    return 'why' in fit ? fit.why : null;
  }

  /**
   * OC-20 C3: what `measure` is checked against: the photos' sizes and the declared size in millimetres. OC-27 `sc-4c`: the
   * shape fields, and the accepted table an update merges into (the merge replaces by key, so the answer read when the turn
   * is committed after a check, with the merged table already in `work`, is the same).
   */
  private measureContext(run: ClaimedRun, claim: C, work: DetailedWork): Parameters<typeof parseMeasureInput>[1] {
    // OC-21: the labelled zooms of earlier turns (the turn's own are added only when it is committed, so both reads agree).
    return {
      photos: this.photoSizes(claim, work), size: { W: work.size.width * 1000, D: work.size.depth * 1000, H: work.size.height * 1000 }, zoomed: work.gates?.zooms.parts ?? [],
      ...(sc4c(run) ? { shape: true, previous: work.gates?.table ?? null, draft: work.gates?.draft ?? null } : {}),
      ...(sc4d(run) ? { joints: true } : {}),
      ...(sc4e(run) ? { marks: { views: photoFrameViewsOf(claim.set, work.photoPlan.photos) } } : {}),
      ...(sc4f(run) ? { keepMarks: true, sc4f: true } : {}),
    };
  }

  /**
   * The results of one turn, every tool use answered exactly once and in the agent's order: what `answered` already holds
   * (the build's, the check's or the finish's result), each zoom re-cropped now, and a line for anything else.
   */
  private async turnResults(run: ClaimedRun, claim: C, work: DetailedWork, uses: readonly ToolUse[], answered: ReadonlyMap<string, StoredUserBlock>, transcript: Transcript): Promise<StoredUserBlock[] | PhotoModelRowOutcome> {
    const results: StoredUserBlock[] = [];
    let zooms = 0;
    // OC-33 (`sc-5g`): what this turn may still show; counted down region by region over all its zooms.
    const room = this.zoomRoomOf(run, claim, work, transcript, answered);
    const shown = { regions: 0, left: room?.left ?? 0 };
    // OC-20 C3 (`sc-3`, first rounds): the turn's first measure is answered from its own input (the same text on every path).
    const measuring = sc3(run) && !work.revision;
    let measured = false;
    for (const use of uses) {
      const known = answered.get(use.id);
      if (known) results.push(known);
      else if (measuring && use.name === 'measure') {
        if (measured) results.push(errorResult(use.id, TEXT.oneMeasurePerTurn));
        else {
          measured = true;
          const read = parseMeasureInput(use.input, this.measureContext(run, claim, work));
          results.push(read.table ? textResult(use.id, read.text) : errorResult(use.id, read.text));
        }
      } else if (use.name === 'zoom' && controlled(run)) {
        const zoom = await this.zoomRegions(run, claim, work, use, room, shown);
        if (typeof zoom === 'string') return zoom;
        results.push(zoom);
      } else if (use.name === 'zoom') {
        zooms += 1;
        if (zooms > AGENT_MAX_ZOOMS_PER_TURN) {
          results.push(errorResult(use.id, `At most ${AGENT_MAX_ZOOMS_PER_TURN} zooms in one turn.`));
          continue;
        }
        const zoom = await this.zoom(run, claim, work, use);
        if (typeof zoom === 'string') return zoom;
        results.push(zoom);
      } else if (isMajor(use.name)) results.push(errorResult(use.id, TEXT.onePerTurn));
      else results.push(errorResult(use.id, TEXT.unknownTool));
    }
    return results;
  }

  /** One zoom: the set and the consent first, then the crop from the stored photo. Whatever is wrong with the input is an answer to the model. */
  private async zoom(run: ClaimedRun, claim: C, work: DetailedWork, use: ToolUse): Promise<StoredUserBlock | PhotoModelRowOutcome> {
    const sizes = this.photoSizes(claim, work);
    const parsed = parseZoomInput(use.input, sizes);
    if ('error' in parsed) return errorResult(use.id, parsed.error);
    const { region } = parsed;
    if (this.host.stopped()) return this.host.shutdown(run);
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return ended;
    const frames = await this.framesOf(run, claim);
    if (!Array.isArray(frames)) return frames;
    try {
      const image = await zoomImage(frames[region.photo]!, sizes[region.photo]!, region);
      const ref: ImageRef = { kind: 'zoom', ...region, sha: image.sha256 };
      claim.agent!.images.set(JSON.stringify(ref), { mediaType: 'image/jpeg', data: image.jpeg.toString('base64') });
      // OC-18 C1: a region that only makes sense on the overview's own pixels gets the crop and a line on the frame.
      const suspect = sc2(run) ? overviewFrameSuspect(region, sizes[region.photo]!, work.photoPlan.edge) : null;
      const hint = suspect ? [{ type: 'text' as const, text: overviewFrameText(region, sizes[region.photo]!, suspect) }] : [];
      return { type: 'tool_result', tool_use_id: use.id, content: [{ type: 'image', ref }, { type: 'text', text: image.text }, ...hint] };
    } catch {
      return errorResult(use.id, 'That region could not be read.');
    }
  }

  /** OC-33 (`sc-5g`, first rounds): the zooms a turn may still show (`zoomRoom`); null where there is no budget (a revision). */
  private zoomRoomOf(run: ClaimedRun, claim: C, work: DetailedWork, transcript: Transcript, answered: ReadonlyMap<string, StoredUserBlock> = new Map()): ZoomRoom | null {
    if (!controlled(run) || work.revision) return null;
    const zooms = work.gates?.zooms ?? emptyGates().zooms;
    return zoomRoom({
      control: work.control ?? newRunControl(), zooms: zooms.n, minZooms: agentTierOf(run, work)?.minZooms ?? AGENT_TIERS[AGENT_DEFAULT_TIER].minZooms,
      photos: zooms.photos.length, needPhotos: Math.min(3, work.photoPlan.photos.length), hasPassing: work.lastPassing !== null,
      images: imageCount(transcript.messages) + imageCount([{ role: 'user', content: [...answered.values()] }]),
      extraImages: roundImageLimits(run.promptVersion, transcript.messages).extra,
    });
  }

  /**
   * OC-33 (`sc-5g`): one zoom use with several regions: each as `zoom` crops it, its image and its line, in order; a region over the
   * turn's cap or the round's budget is a line alone and is not cropped. `shown` counts over all zoom uses of the turn; a region
   * that does not read uses up nothing.
   */
  private async zoomRegions(run: ClaimedRun, claim: C, work: DetailedWork, use: ToolUse, room: ZoomRoom | null, shown: { regions: number; left: number }): Promise<StoredUserBlock | PhotoModelRowOutcome> {
    const content: StoredResultPart[] = [];
    let images = 0;
    // One line of room is kept for the line that ends the list.
    for (const region of zoomRegionsOf(use.input)) {
      if (shown.regions >= AGENT_MAX_ZOOMS_PER_TURN || content.length >= AI_CONVERSE_LIMITS.maxToolResultBlocks - 2) { content.push({ type: 'text', text: `At most ${AGENT_MAX_ZOOMS_PER_TURN} regions in one turn.` }); break; }
      if (room && shown.left <= 0) { content.push({ type: 'text', text: room.next === 'measure' ? SC5G_TEXT.overMeasure : SC5G_TEXT.overBuild }); break; }
      const one = await this.zoom(run, claim, work, { id: use.id, name: use.name, input: isRecord(region) ? region : {} });
      if (typeof one === 'string') return one;
      if (one.type !== 'tool_result') continue;
      const image = one.content.find((part) => part.type === 'image');
      if (image) {
        content.push(image);
        images += 1;
        shown.regions += 1;
        shown.left -= 1;
      }
      content.push({ type: 'text', text: one.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n') });
    }
    if (content.length === 0) content.push({ type: 'text', text: 'zoom needs regions, each with photo (an integer) and x0, y0, x1, y1 (numbers, original photo pixels).' });
    return { type: 'tool_result', tool_use_id: use.id, content, ...(images === 0 ? { is_error: true as const } : {}) };
  }

  /** OC-39 (`sc-5g`): a correction's first program: the source of the version it corrects, as `prepareRevision` showed it. */
  private async baseProgram(run: ClaimedRun, claim: C, work: DetailedWork): Promise<{ program: SentProgram | null } | { outcome: PhotoModelRowOutcome }> {
    const { base } = claim;
    if (!work.revision || !base) return { program: null };
    if (isRecord(base.buildReport) && isRecord(base.buildReport.files) && base.buildReport.files.source === 'source.py') {
      const bytes = await this.get(run, photoModelVersionScriptKey(run.id, base.n, 'source.py'));
      if (bytes === 'UNAVAILABLE') return { outcome: await this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE') };
      try { if (bytes !== 'MISSING') return { program: { source: new TextDecoder('utf-8', { fatal: true }).decode(bytes), language: 'python' } }; } catch { /* the forma script below */ }
    }
    return { program: base.script ? { source: base.script, language: 'forma' } : null };
  }

  /** OC-33 (`sc-5g`): the turns a review started now would get (`reviewTurns`). */
  private async reviewPlan(run: ClaimedRun, work: DetailedWork, tier: AgentTier): Promise<0 | 1 | 2> {
    const spent = await this.host.store.roundSpend(run, new Date(work.roundStartedAt)).catch(() => null);
    return reviewTurns({ calls: tier.callCap - run.roundCalls - AGENT_FINISH_NOW_CALLS - 1, budgetMicroUsd: tier.budgetMicroUsd, spentMicroUsd: spent, reserveMicroUsd: tier.finishReserveMicroUsd, owed: !work.revision && work.checksUsed === 0 });
  }

  /**
   * OC-33 (`sc-5g`): a call that a monthly ceiling would refuse, in a round with a passing build: looked at once more after ten minutes
   * (the crossing counts what other runs have in flight), then the round finishes with that build instead of waiting for the
   * next month. Undefined: the round waits, as every other version, for there is nothing to finish with.
   */
  private finishInstead(run: ClaimedRun, work: DetailedWork): ((code: string) => Promise<AgentStepResult>) | undefined {
    if (!controlled(run) || !work.lastPassing) return undefined;
    return async (code) => {
      if (work.control?.ceilingSeen) {
        this.host.log.warn(`Photo model: run ${run.id} round ${run.round.id}: a monthly ceiling (${code}) refuses its next call; it finishes with build ${work.lastPassing!.build}.`);
        return this.finishOrFail(run, work, code, code);
      }
      const next: DetailedWork = { ...work, control: { ...(work.control ?? newRunControl()), ceilingSeen: true } };
      if (!(await this.host.store.saveWork(run, { ...next }, { expect: guardOf(work) }))) return 'lost';
      return (await this.host.store.release({ ...run, work: { ...next } }, { afterMs: CEILING_RECHECK_MS, countAttempt: false, code })) ? 'delayed' : 'lost';
    };
  }

  /** The turn's results as the next user message, committed with the step (`AGENT`, or back to it from a build or a check). */
  private async commitTurn(
    run: ClaimedRun, claim: C, work: DetailedWork, transcript: Transcript, results: StoredUserBlock[], word: string, changeIn: Partial<DetailedWork>, to: PhotoModelStep, tier: AgentTier,
    checked: { j: number; differences: number | null; structural?: number | null } | null = null,
  ): Promise<AgentStepResult> {
    let change = changeIn;
    // Part A3 (spec §5.5): the escalation is decided here, when the turn's results are all in and before the E4 line, so the
    // agent is never told to finish and then given a larger cap. At most once per round (`escalationTrigger`).
    // OC-20 C2/C8 (`sc-3`): the turn's answered zooms go into the log, tagged with the checks answered before they were asked for.
    if (sc3(run)) {
      const turnUses = pendingToolUses(transcript) ?? [];
      const base = change.gates ?? work.gates ?? emptyGates();
      if (controlled(run)) {
        const { n, made } = zoomRegionsMade(turnUses, results);
        const zooms = { ...withZooms(base.zooms, made, work.checksUsed), n: base.zooms.n + n };
        const { applying, stuck, ...control } = change.control ?? work.control ?? newRunControl();
        // Only turns of refused zooms in a row count: any other use, or none, starts it over (code review).
        const zoomsOnly = turnUses.length > 0 && turnUses.every((use) => use.name === 'zoom');
        const measuring = turnUses.some((use) => use.name === 'measure');
        const built = change.buildLog !== undefined && change.buildLog.at(-1)?.calculation !== true;
        // The allowance starts anew after the first measure sent, a real build's result, a review's, and a refused finish (it may name parts to zoom).
        const milestone = (measuring && !control.measured) || checked !== null || built || turnUses.some((use) => use.name === 'finish');
        const waits = checked !== null ? (checked.differences ?? 0) > 0 : applying === true && !built;
        change = {
          ...change, gates: { ...base, zooms },
          control: { ...control, ...(n > 0 && !control.measured ? { zoomTurns: control.zoomTurns + 1 } : {}), ...(measuring ? { measured: true as const } : {}), ...(milestone ? { mark: zooms.n } : {}), ...(zoomsOnly && stuck ? { stuck } : {}), ...(waits ? { applying: true as const } : {}) },
        };
      } else {
        change = { ...change, gates: { ...base, zooms: withZooms(base.zooms, zoomsMade(turnUses, results), work.checksUsed) } };
      }
    }
    const merged: DetailedWork = { ...work, ...change };
    const lean = leanRules(run, merged);
    let current = tier;
    const extra: StoredUserBlock[] = [];
    const turn: Partial<DetailedWork> = {};
    if (merged.tier) {
      // OC-22: a precision revision runs on Opus high from its start and never escalates (its caps stay the REVISE ones).
      const precise = isPrecisionRevision(merged.revision);
      // OC-29 E (lean): a COMPLEX round's Sonnet build phase escalates (back to Opus) as a MODERATE round does.
      const buildPhase = lean && merged.buildPhase !== undefined;
      const mayStillEscalate = !merged.escalation && !precise && (mayEscalate(merged.tier) || buildPhase) && !merged.lastPassing;
      // OC-33 (`sc-5g`): not between a review's differences and the build that answers them (`applying`): that build is in the review's plan.
      const applying = merged.control?.applying === true;
      const mayWarn = merged.lastPassing !== null && !merged.budgetWarned && !applying;
      // Never in a revision (it edits a model that passed), nor while the first measure is what comes next.
      const mayAskPass = controlled(run) && !merged.revision && merged.control?.measured === true && merged.lastPassing === null && !merged.control?.passAsked && !toldToFinish(transcript);
      // OC-39 (`sc-5g`, first rounds): the passing build is the last one and no reviewer has seen any.
      const mayAskReview = controlled(run) && !merged.revision && merged.checksUsed === 0 && merged.reviewWaived === undefined && !merged.control?.reviewAsked
        && merged.lastPassing !== null && merged.lastPassing.build === merged.lastBuilt?.build && !toldToFinish(transcript);
      // The round's ledger spend, only when a rule looks at it; a read that fails only skips the budget rules this turn.
      const spent = mayStillEscalate || mayWarn || mayAskPass || mayAskReview || (applying && checked !== null) ? await this.host.store.roundSpend(run, new Date(work.roundStartedAt)).catch(() => null) : null;
      const trigger = escalationTrigger({
        tier: merged.tier, escalated: merged.escalation !== undefined || precise, current: tier, builds: merged.buildLog.filter((entry) => !entry.calculation).map((entry) => entry.status), hasPassingBuild: merged.lastPassing !== null,
        check: checked, roundCalls: run.roundCalls, spentMicroUsd: spent, toldToFinish: toldToFinish(transcript),
        ...(sc4c(run) ? { sc4c: true, kinds: merged.buildLog.filter((entry) => !entry.calculation).map(buildFailureKind) } : {}), ...(lean ? { lean: true } : {}), ...(buildPhase ? { buildPhase: true } : {}),
        ...(sc4f(run) ? { sc4f: true } : {}),
      });
      if (trigger) {
        turn.escalation = { from: merged.tier, to: 'OPUS_HIGH', trigger, roundCalls: run.roundCalls };
        // The escalated row (with the REVISE caps in a revision round, part A5).
        current = effectiveTier({ tier: merged.tier, escalation: turn.escalation, revision: merged.revision, longCalls: merged.longCalls === true }, tierRules(run))!;
        // The tools stay as the round began (a changed tool text would invalidate every earlier thinking block): the extra
        // check is said in the conversation instead.
        if (current.checks > toolChecks(merged, run)) extra.push({ type: 'text', text: checksNowText(current.checks) });
        this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} escalates ${merged.tier} -> Opus high (${trigger}) at round call ${run.roundCalls}.`);
      } else if (mayAskReview && spent !== null && reviewDue(spent, current.budgetMicroUsd)) {
        // Before the "budget nearly used" line, which would send the round to finish without its review.
        extra.push({ type: 'text', text: SC5G_TEXT.reviewNow });
        turn.control = { ...(merged.control ?? newRunControl()), reviewAsked: true };
      } else if (mayWarn && spent !== null && nearlyUsedBudget(spent, current.budgetMicroUsd)) {
        // E3 with a passing build (spec §5.5): the agent is told, once, to finish with it.
        extra.push({ type: 'text', text: TEXT.budgetNearlyUsed });
        turn.budgetWarned = true;
        if (lean) this.host.log.log(`Photo model: run ${run.id} round ${run.round.id}: the "budget nearly used" line at ${spent} micro-USD of ${current.budgetMicroUsd}.`);
      } else if (applying && checked !== null && spent !== null && nearlyUsedBudget(spent, current.budgetMicroUsd)) {
        extra.push({ type: 'text', text: SC5G_TEXT.applyThenFinish });
      } else if (mayAskPass && ((spent !== null && passDue(spent, current.budgetMicroUsd)) || imageCount(transcript.messages) + imageCount([{ role: 'user', content: results }]) >= PASS_ASKED_IMAGES + roundImageLimits(run.promptVersion, transcript.messages).extra)) {
        // OC-33 (`sc-5g`): half of the budget, or most of the images, and nothing to finish with yet: one line asks for it.
        extra.push({ type: 'text', text: SC5G_TEXT.passFirst });
        turn.control = { ...(merged.control ?? newRunControl()), passAsked: true };
      }
    }
    // OC-29 B2 (`sc-4c`, first rounds): after a turn with a measure, while the first build is to come and lacks zooms (this
    // turn's included: the agent sees them now), the numbers the coverage gate would refuse it with.
    const needs = sc4c(run) && !merged.revision && firstBuildDue(merged) && merged.gates?.table && (pendingToolUses(transcript) ?? []).some((use) => use.name === 'measure')
      ? coverageNeeds(merged.gates.zooms, current.minZooms, merged.photoPlan.photos.length) : null;
    if (needs) extra.push({ type: 'text', text: SC4C_COST_TEXT.zoomStatus(needs.zooms, needs.photos, needs.minZooms, needs.needPhotos) });
    // OC-33 (`sc-5g`): after a zoom turn before the first measure: what is left, or that measure is next.
    if (controlled(run) && !merged.control?.measured && (pendingToolUses(transcript) ?? []).some((use) => use.name === 'zoom')) {
      const room = this.zoomRoomOf(run, claim, merged, { ...transcript, messages: [...transcript.messages, { role: 'user', content: results }] });
      if (room) extra.push({ type: 'text', text: room.left > 0 ? SC5G_TEXT.zoomsLeft(room.left, room.turns ?? 1) : SC5G_TEXT.measureNext });
    }
    // OC-29 A1 (`sc-4c`): the conversation is never pruned, so once a round, near the request's limits, the agent is told to finish.
    // OC-29 E (lean, architect review): only once a passing build exists; without one the line would only stop the gates and an
    // escalation (`toldToFinish`, `nearEnd`) and leave nothing to finish with.
    // OC-36 (`sc-5g`): nor between a review's differences and the build that answers them, as the budget line: "finish now" there
    // ended rounds with the build the review had just found wrong. `control.applying` is only ever set under `sc-5g`.
    if (sc4c(run) && !merged.contextWarned && merged.control?.applying !== true && ((!lean && !controlled(run)) || merged.lastPassing !== null)
      && agentContextAction(true, merged.promptTokens, imageCount(transcript.messages) + imageCount([{ role: 'user', content: results }]), merged.imageChars ?? 0, roundImageLimits(run.promptVersion, transcript.messages)) === 'nearlyFull') {
      extra.push({ type: 'text', text: SC4C_COST_TEXT.contextNearlyFull });
      turn.contextWarned = true;
      if (lean) this.host.log.log(`Photo model: run ${run.id} round ${run.round.id}: the "conversation nearly full" line at prompt ${merged.promptTokens} tokens.`);
    }
    // E4 (spec §5.5): with three calls left the agent is told to finish with what it has.
    const finishNow = current.callCap - run.roundCalls <= AGENT_FINISH_NOW_CALLS && !results.some((block) => block.type === 'text' && block.text === TEXT.finishNow)
      ? [{ type: 'text' as const, text: TEXT.finishNow }] : [];
    const content = [...results, ...extra, ...finishNow];
    const next = nextTranscript(transcript, { role: 'user', content });
    if (next.seq > PHOTO_MODEL_TRANSCRIPT_MAX_SEQ) return this.host.fail(run, 'INTERNAL');
    const written = await this.writeTranscript(run, claim, next, word, null);
    if ('outcome' in written) return written.outcome;
    const { check: _check, pendingBuild: _pending, ...rest } = work;
    const committed: DetailedWork = { ...rest, ...change, ...turn, seq: next.seq, transcriptSha: written.sha256, after: written.after };
    // OC-29 E (lean): the turn after which a COMPLEX round's first build is due goes on in the build phase's conversation.
    const handed = to === 'AGENT' && this.handoffDue(run, committed, current, next) ? await this.handOff(run, claim, committed, next) : null;
    return this.advance(run, to, handed ?? committed, guardOf(work));
  }

  /**
   * OC-29 E (lean): whether this committed turn hands a COMPLEX first round over to its build phase: the Opus conversation has
   * an accepted table and enough zooms for the first build (`coverageGap`, this turn's zooms included: the agent sees them in
   * its next call), no build yet, no escalation, and nothing tells it to finish. At most once a round. Architect review B: not
   * while a refused table is kept as the draft (`gates.draft`, newer than the accepted one): the build phase sees only the
   * accepted table, so its `update: true` would merge into a draft it never saw; the handoff waits for the fix to be accepted.
   */
  private handoffDue(run: ClaimedRun, work: DetailedWork, tier: AgentTier, transcript: Transcript): boolean {
    if (!leanRules(run, work) || work.revision || work.tier !== 'COMPLEX' || work.escalation || work.buildPhase || work.buildPhaseOff || work.forceFinish) return false;
    if (work.builds > 0 || !work.gates?.table || work.gates.draft || toldToFinish(transcript) || work.budgetWarned || work.contextWarned) return false;
    return coverageGap(work.gates.zooms, tier.minZooms, work.photoPlan.photos.length) === null;
  }

  /**
   * OC-29 E (lean): the build phase's first message as a newer seq of the agent's transcript (`buildPhaseSeed`), and the round
   * pointed at it; `buildPhase.from` keeps where the Opus conversation ended. Null when the seed cannot be made or written:
   * the Opus conversation then simply goes on (the handoff is not tried again), so a handoff never stops a round.
   */
  private async handOff(run: ClaimedRun, claim: C, work: DetailedWork, opus: Transcript): Promise<DetailedWork | null> {
    const first = opus.messages[0];
    // Architect review B: the whole accepted table (rows, scales, profiles with their points, what acceptance asked).
    const seed = first?.role === 'user' && work.gates?.table ? buildPhaseSeed(first.content, seedZooms(conversationZooms(opus.messages)), seedTableText(work.gates.table)) : null;
    const transcript: Transcript | null = seed ? { v: TRANSCRIPT_VERSION, seq: opus.seq + 1, messages: [{ role: 'user', content: seed }] } : null;
    const written = transcript && transcript.seq <= PHOTO_MODEL_TRANSCRIPT_MAX_SEQ ? await this.writeQuietly(run, claim, transcript) : null;
    if (!transcript || !written) {
      this.host.log.warn(`Photo model: run ${run.id} round ${run.round.id}: the build phase could not be started; the round goes on in one conversation.`);
      return { ...work, buildPhaseOff: true };
    }
    const { imageChars: _chars, ...rest } = work;
    this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} hands its builds to the build phase (${transcript.messages[0]!.content.length} blocks).`);
    return {
      ...rest, seq: transcript.seq, transcriptSha: written.sha256, after: written.after, promptTokens: 0,
      buildPhase: { from: { seq: work.seq, transcriptSha: work.transcriptSha, after: work.after, promptTokens: work.promptTokens } },
    };
  }

  /** OC-29 E: one transcript object written as `writeTranscript` writes it, but a failure is only a null (never the run's retry or failure). */
  private async writeQuietly(run: ClaimedRun, claim: C, transcript: Transcript, word: string = TRANSCRIPT_WORDS.handoff): Promise<{ sha256: string; after: PhotoModelTranscriptAfter } | null> {
    const after: PhotoModelTranscriptAfter = { toolUseId: word, writer: claim.agent?.writer ?? randomUUID() };
    const { bytes, sha256 } = encodeTranscript(transcript);
    const stored = await this.put(run, photoModelTranscriptKey(run.id, run.round.id, transcript.seq, after), bytes).catch(() => false);
    return stored ? { sha256, after } : null;
  }

  /**
   * OC-29 E and C (lean): a refusal in the build phase goes back to Opus rather than ending the round (the owner's condition:
   * nothing new may stop a vendor getting a result).
   *  - The build phase's first call (no answer in its conversation yet) refused by the provider, the client or the model: the
   *    Opus conversation is taken up again (`undoBuildPhase`).
   *  - Architect review C: a later call of an unescalated build phase refused by the model (AI_REFUSAL): the round escalates
   *    (REFUSAL, once) and the same request is made again on Opus in the build conversation. The claude-api skill (Sonnet 5.5,
   *    model-migration.md): "thinking blocks are tied to the model and the conversation (only Claude Opus 5.5 on the Claude API
   *    and Google Cloud Vertex AI ... read its blocks)", so Opus keeps Sonnet's reasoning. A refusal after the escalation takes
   *    the usual path.
   * Null: the failure takes its usual path.
   */
  private async leanFallback(run: ClaimedRun, claim: C, work: DetailedWork, transcript: Transcript, error: unknown): Promise<AgentStepResult | null> {
    if (!leanRules(run, work) || !(error instanceof AiError) || error instanceof AiNotSentError) return null;
    // The client's own refusal of the request (AI_REQUEST_INVALID) and too large an input count as the seed's fault too.
    if (this.firstBuildPhaseCall(run, work, transcript) && ['AI_PROVIDER_REQUEST', 'AI_REFUSAL', 'AI_REQUEST_INVALID', 'AI_INPUT_TOO_LARGE'].includes(error.code)) return this.undoBuildPhase(run, claim, work, error.code);
    if (error.code === 'AI_REFUSAL' && work.buildPhase !== undefined && !work.escalation && work.tier) {
      const escalation: AgentEscalation = { from: work.tier, to: 'OPUS_HIGH', trigger: 'REFUSAL', roundCalls: run.roundCalls };
      this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} escalates its build phase ${work.tier} -> Opus high (REFUSAL) at round call ${run.roundCalls}; the call is made again on Opus.`);
      const next: DetailedWork = { ...work, escalation };
      if (!(await this.host.store.saveWork(run, { ...next }, { expect: guardOf(work) }))) return 'lost';
      return { next: { ...run, work: { ...next } } };
    }
    return null;
  }

  /** OC-29 E (lean): the next call would be the build phase's first (its conversation is the seed alone, perhaps with a cut-off note). */
  private firstBuildPhaseCall(run: ClaimedRun, work: DetailedWork, transcript: Transcript): boolean {
    return leanRules(run, work) && work.buildPhase !== undefined && !work.escalation && transcript.messages.length === 1;
  }

  /**
   * OC-29 E (lean): the build phase is undone: the Opus conversation it was seeded from, written again as a newer seq of the
   * same messages (byte for byte, so its cache still matches), and the round pointed back at it; it is not handed off again.
   */
  private async undoBuildPhase(run: ClaimedRun, claim: C, work: DetailedWork, code: string): Promise<AgentStepResult> {
    const from = work.buildPhase!.from;
    const loaded = await this.loadTranscript(run, from.seq, from.transcriptSha, from.after, null);
    if ('outcome' in loaded) return loaded.outcome;
    const back: Transcript = { v: TRANSCRIPT_VERSION, seq: work.seq + 1, messages: loaded.transcript.messages };
    const written = await this.writeTranscript(run, claim, back, TRANSCRIPT_WORDS.handoff, null);
    if ('outcome' in written) return written.outcome;
    this.host.log.warn(`Photo model: run ${run.id} round ${run.round.id}: the build phase's first call failed (${code}); the round goes on in the Opus conversation.`);
    const { buildPhase: _phase, ...rest } = work;
    // Architect review D: the Opus conversation's own last prompt comes back with it (the look-ahead prices from it).
    const next: DetailedWork = { ...rest, buildPhaseOff: true, seq: back.seq, transcriptSha: written.sha256, after: written.after, promptTokens: from.promptTokens ?? 0 };
    if (!(await this.host.store.saveWork(run, { ...next }, { expect: guardOf(work) }))) return 'lost';
    return { next: { ...run, work: { ...next } } };
  }

  // -------------------------------------------------------------------------------------------------------- AGENT_BUILD

  /** The `build` tool: the source under `b<k>/`, the wait at AGENT_BUILD (the store writes `work.lastBuild` with it), the job. */
  private async startBuild(run: ClaimedRun, claim: C, work: DetailedWork, toolUseId: string, language: PhotoModelSculptLanguage, code: string, responses: { apply: number; reject: number } | null = null, calculation = false): Promise<AgentStepResult> {
    const build = work.builds + 1;
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return ended;
    if (!(await this.host.store.renew(run))) return 'lost';
    const key = photoModelSculptSourceKey(run.id, run.round.id, build, language === 'python' ? 'source.py' : 'script.forma');
    if (!(await this.put(run, key, Buffer.from(code, 'utf8')))) return this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE');
    const waiting: DetailedWork = { ...work, builds: build, pendingBuild: { toolUseId, language, ...(responses ? { responses } : {}), ...(calculation ? { calculation: true as const } : {}) }, noToolTurns: 0 };
    const wait = await this.host.store.waitForWorker(run, 'AGENT_BUILD', PHOTO_MODEL_SCULPT_DEADLINE_SECONDS, { build, work: { ...waiting }, expect: guardOf(work) });
    if (!wait) return 'lost';
    await this.enqueueSculpt(run, build, wait, 1, language);
    return 'waiting-worker';
  }

  /**
   * OC-27 `sc-4b`: the job carries `mode: 'plan'` (no union, clay previews); every earlier version's payload is as it was.
   * OC-27 `sc-4c` (§5.0c B): a Python build also carries the prelude (`AGENT_PRELUDE`, `p2` since §5.0f; the worker runs its source
   * after the helper prelude).
   */
  private async enqueueSculpt(run: ClaimedRun, build: number, wait: string, tries: number, language: PhotoModelSculptLanguage): Promise<void> {
    const waitMs = waitMsOf(wait);
    try {
      if (waitMs === null) throw new Error('wait');
      await this.host.sculptJobs.enqueue({ type: PHOTO_MODEL_SCULPT_JOB, runId: run.id, roundId: run.round.id, build, wait, waitMs, tries, language, ...(sc4b(run) ? { mode: 'plan' as const } : {}),
        ...(sc4c(run) && language === 'python' ? { prelude: AGENT_PRELUDE } : {}) });
    } catch (error) {
      // As a render job: a refused enqueue counts as the try; the row's deadline passes and the job is sent once more.
      this.host.log.warn(`Photo model: a sculpt job could not be enqueued (${(error as Error)?.name ?? 'error'}); its deadline will count the try.`);
    }
  }

  /** Back from the sculpt job, or its deadline passed: the build's tool result, read from exactly the build, wait and try the row names. */
  private async afterBuild(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    const work = detailedWorkOf(run.work);
    const tier = work ? agentTierOf(run, work) : null;
    const size = work?.size;
    const last = work?.lastBuild;
    const pending = work?.pendingBuild;
    if (!work || !tier || !size || !last || !pending || last.build !== work.builds) return this.host.fail(run, 'INTERNAL');
    const { worker } = run;
    const attempt = { build: last.build, wait: waitNonce(last.waitMs), tries: last.tries, language: pending.language };
    let gates: GateState = work.gates ?? emptyGates();
    let block: StoredUserBlock;
    let entry: BuildEntry = {
      build: last.build, tries: last.tries, language: pending.language, status: 'NO_RESULT', parts: 0, tris: 0, union: 'NONE', ms: 0, passed: false, deltas: null,
      ...(sc4b(run) ? { toolUseId: pending.toolUseId } : {}), ...(pending.calculation ? { calculation: true as const } : {}),
    };
    let built = false;
    let passed = false;
    // OC-27 D (§5.0h, `sc-4e`): the outline over the front photo, after the build's own result.
    let overlayParts: StoredResultPart[] = [];

    if (worker.done && worker.failureCode !== null) {
      // Only an unavailable sandbox is a job failure (spec §5.7): DETAILED starts pause, never all enrolment.
      const effect = workerFailureEffect('AGENT_BUILD', worker.failureCode);
      if (effect.kind === 'FAIL_ROUND' && effect.pauseDetailedMs) {
        this.host.pauseDetailedStarts(effect.pauseDetailedMs);
        this.host.log.warn(`Photo model: DETAILED starts paused for ${Math.round(effect.pauseDetailedMs / 60_000)} min after ${worker.failureCode}.`);
      }
      return this.finishOrFail(run, work, worker.failureCode, worker.failureCode);
    }
    if (worker.done) {
      // The row answered for THIS wait and try: nothing else is read (a late job of build k-1 wrote elsewhere, and its report names itself).
      if (worker.tries !== last.tries) return this.host.fail(run, 'INTERNAL');
      const read = await this.readBuild(run, attempt, size);
      if ('outcome' in read) return read.outcome;
      if ('missing' in read) block = errorResult(pending.toolUseId, TEXT.buildNoResult);
      else {
        const { report, geometry, glb } = read;
        built = report.status === 'BUILT';
        // Part A5: in a revision round a passing build is also within the drift bound (a forced finish falls back to it).
        const drift = built ? this.driftOf(run, work, report) : null;
        passed = built && geometry.ok && (drift === null || driftWithinLimit(drift));
        // OC-33: a program taken for a calculation that did print a model is a build like any other.
        if (built && entry.calculation) {
          const { calculation: _not, ...build } = entry;
          entry = build;
        }
        entry = { ...entry, status: report.status, parts: report.parts.length, tris: report.tris, union: report.union, ms: report.ms, passed, deltas: geometry.deltas };
        if (sc3(run)) {
          // OC-20 C3/C11: the table's rows the build does not follow, and whether it stands (lines only: never part of `passed`).
          const extra: string[] = [];
          if (built) {
            // OC-27 `sc-4b`: the table's rows, the mirrored and tapered parts are matched on the parts as their pieces make them up.
            const view = checkView(run, report, glb, gates.table);
            const rows = gates.table ? measureDeltas(gates.table, view.report) : [];
            if (rows.length > 0) extra.push(GATE_TEXT.measureRows(rows));
            // OC-21 A3: each part's material thickness, measured through the model, against the table and the ranges. A4: a stretch of the table.
            // A revision is held only on the parts it changed (the others keep the base as the vendor accepted it).
            const changedNow = drift ? driftChangedParts(drift) : null;
            const skipped: string[] = [];
            // OC-27 `sc-4b`: a piece of a part is not a part of its own (its thickness says nothing of the part's; no row binds to it).
            const measured = partThicknesses(glb, (name) => skipped.push(name))?.filter((part) => (!changedNow || changedNow.has(part.part)) && !view.pieces.has(part.part)) ?? null;
            if (skipped.length > 0) this.host.log.warn(`Photo model: run ${run.id} build ${last.build}: thickness not measured on ${skipped.length} part(s) with a node transform.`);
            const thick = measured ? thicknessDeltas(gates.table?.thickness ?? [], measured, view.report) : null;
            if (thick && thick.lines.length > 0) extra.push(GATE_TEXT.thicknessRows(thick.lines));
            const k = gates.table && !work.revision ? stretchAgainstTable(gates.table.parts, view.report) : null;
            if (k !== null) extra.push(`Must be fixed before finish:\n- ${GATE_TEXT.stretchTable(k)}`);
            // OC-22: the parts built from one mirrored half, checked for mirror symmetry.
            const mirrored = symmetryDeltas(this.symmetricNames(work, gates), view.glb, view.report);
            if (mirrored && mirrored.lines.length > 0) extra.push(`Must be fixed before finish:\n- ${GATE_TEXT.symmetry(mirrored.lines)}`);
            // OC-23: each tapered part's top and bottom width, measured through the model, against the table.
            const tapered = gates.table && !work.revision ? taperDeltas(gates.table.parts, view.glb, view.report) : null;
            if (tapered && tapered.lines.length > 0) extra.push(`Must be fixed before finish:\n- ${GATE_TEXT.taper(tapered.lines)}`);
            // OC-27 `sc-4b`: a rigid part inside a soft one, on every build (a revision: on the parts it changed); refused at finish.
            if (sc4b(run)) {
              const probe = this.embeddingOf(run, last.build, glb, report, view.pieces);
              const held = probe?.checked ? probe.embedded.filter((found) => !changedNow || changedNow.has(found.part)) : [];
              entry = { ...entry, embedded: { checked: probe?.checked === true, parts: held } };
              extra.push(!probe?.checked ? SC4B_TEXT.embeddedUnchecked : held.length > 0 ? `Must be fixed before finish:\n- ${SC4B_TEXT.embedded(held.map(embeddedLine))}` : SC4B_TEXT.embeddedNone);
              if (held.length > 0) this.host.log.log(`Photo model: run ${run.id} build ${last.build}: ${held.length} rigid part(s) inside soft ones, deepest ${held[0]!.depthMm} mm.`);
            }
            // OC-27 `sc-4c`: each part the table declares curved or soft, read on the build: lines, and (§5.0f) the clear differences
            // in a declared crown or rounded edge as must-fix (finish refuses them once, `formHeld`).
            if (sc4c(run) && gates.table && !work.revision) {
              // §5.0c B: a build run with the prelude may hold the helper's notes of the values its limits changed (its script).
              // OC-27 §5.0f: p2 writes the same notes as p1 (in their `# p1 soft_block` form).
              const notes = report.prelude !== undefined && gates.table.parts.some(declaresForm) ? await this.helperNotesOf(run, attempt) : new Map<string, HelperNote>();
              const read = this.formsOf(run, last.build, gates.table, glb, view, notes);
              if (read.forms.length > 0) entry = { ...entry, forms: read.forms };
              if (read.lines.length > 0) extra.push(SC4C_TEXT.form(read.lines));
              // OC-27 §5.0f: the differences finish refuses (once) are listed as such on every build.
              const held = formHeld(read.forms);
              if (held.length > 0) extra.push(`Must be fixed before finish:\n- ${formHeldText(held)}`);
            }
            // OC-27 §5.0g (`sc-4d`, architect review: lines only): the table's joints read on every build of a first round. Never
            // a refusal and never "must be fixed": the ones not met are JOINT_UNMET (the build log, the API log, the reviewer).
            if (sc4d(run) && gates.table?.joints && !work.revision) {
              const read = this.jointsOf(run, last.build, gates.table, glb, report);
              if (read) {
                entry = { ...entry, joints: read };
                extra.push(jointLines(read));
                const unmet = jointsUnmet(read);
                if (unmet.length > 0) this.host.log.log(`Photo model: run ${run.id} build ${last.build}: JOINT_UNMET ${unmet.map((result) => `${jointLabel(result.joint)} ${result.missing ? 'missing' : `${result.worstMm} mm`}`).join('; ')}.`);
              } else extra.push(SC4D_TEXT.unreadable);
            }
            // OC-27 D (§5.0h, `sc-4e`): the build's outline over the front photo, once a round (the first build after the front
            // camera), never with a wrong camera: no camera, no overlay (the measure answer said why).
            if (sc4e(run) && gates.table?.camera && gates.overlaid === undefined && !work.revision) {
              const drawn = await this.overlayOf(run, claim, work, attempt, glb, gates.table.camera);
              if ('outcome' in drawn) return drawn.outcome;
              // Once a round, drawn or not (code review: a reason is not repeated on every later build).
              gates = { ...gates, overlaid: last.build };
              if ('ref' in drawn) overlayParts = [{ type: 'image', ref: drawn.ref }, { type: 'text', text: SC4E_TEXT.agent(gates.table!.camera!.photo, gates.table!.camera!.rmsMm) }];
              else extra.push(SC4E_TEXT.agentNone(drawn.why));
            }
            const unstable = stabilityCheck(report);
            if (unstable) extra.push(unstable);
            // OC-30 step 4 (`sc-5a`, §3.6): the code-only checks V1 on every build of a first round (a part hidden inside another,
            // mirror twins that differ, what changed since the review). Lines only: never must-fix, never part of `passed`. After
            // every older line, so the result's text cut never drops one of those for them (code review).
            if (sc5a(run) && !work.revision) {
              const v1 = this.v1Of(run, last.build, glb, report, gates, materialSelection(run, work));
              entry = { ...entry, v1: v1.entry };
              if (v1.lines.length > 0) extra.push(`${SC5A_TEXT.header(v1.dropped)}\n- ${v1.lines.join('\n- ')}`);
              // "Not read" once a round (architect review: not repeated on every build).
              else if (v1.entry.unread && !gates.v1UnreadSaid) extra.push(SC5A_TEXT.unread);
              const { lastSight: _stale, ...rest } = gates;
              gates = {
                ...rest, ...(v1.seen.size > 0 ? { seen: [...v1.seen.entries()].map(([part, build]) => ({ part, build })).slice(-V1_SEEN_MAX) } : {}), ...(v1.sight ? { lastSight: { build: last.build, parts: v1.sight } } : {}),
                ...(v1.entry.unread ? { v1UnreadSaid: true as const } : {}), ...(v1.driftLined && rest.reviewed ? { reviewed: { ...rest.reviewed, lined: true } } : {}),
              };
              if (v1.entry.unread) this.host.log.warn(`Photo model: run ${run.id} build ${last.build}: the V1 checks were not read (bound or file).`);
              if (v1.lines.length > 0 || v1.entry.others > 0) {
                this.host.log.log(`Photo model: run ${run.id} build ${last.build}: V1 ${v1.entry.hidden.length} hidden, ${v1.entry.twins.length} twin(s) differing, drift ${v1.entry.drift ? 'read' : 'none'}; ${v1.entry.others} other part(s) not visible from outside.`);
              }
            }
          }
          // OC-30 step 5 (`sc-5b`): a build after the review against the same answers, at no cost. Last, and lines only, as V1's.
          // Only on a build that passed: one that did not is built again anyway (code review: the reading is CPU on this thread).
          if (passed && closedReview(run, work) && gates.answers) {
            const compared = this.comparedWith(run, last.build, glb, gates.answers);
            if (compared) {
              const found = compared.filter((each) => each.verdict === 'contradict');
              const before = gates.contradicted ?? [];
              const fresh = found.filter((each) => !before.includes(each.q)), still = found.filter((each) => before.includes(each.q));
              const solved = compared.filter((each) => each.verdict === 'agree' && before.includes(each.q));
              if (fresh.length + still.length + solved.length > 0) {
                extra.push(SC5B_TEXT.later({ fresh: fresh.slice(0, CLOSED_REVIEW_LINES_MAX).map(contradictionLine), more: Math.max(0, fresh.length - CLOSED_REVIEW_LINES_MAX), still: still.map((each) => questionSubject(each.q)), solved: solved.map((each) => questionSubject(each.q)) }));
              }
              entry = { ...entry, reading: readingEntryOf(compared) };
              gates = { ...gates, contradicted: found.map((each) => each.q) };
            }
          }
          if (!built) entry = { ...entry, errorClass: formaErrorClass(report.message) };
          block = built ? this.builtResult(pending.toolUseId, attempt, report, geometry, size, drift, extra, sc4b(run)) : errorResult(pending.toolUseId, cut((report.message ?? '').trim() || 'the build failed', RESULT_TEXT_MAX));
          if (overlayParts.length > 0 && block.type === 'tool_result') block = { ...block, content: [...block.content, ...overlayParts] };
        } else {
          block = built ? this.builtResult(pending.toolUseId, attempt, report, geometry, size, drift) : errorResult(pending.toolUseId, cut((report.message ?? '').trim() || 'the build failed', RESULT_TEXT_MAX));
        }
        this.host.log.log(`Photo model: run ${run.id} build ${last.build} try ${last.tries}: ${report.status}, ${report.parts.length} parts, ${report.tris} triangles, union ${report.union}, ${report.ms} ms, passed ${passed}.`);
      }
    } else {
      const effect = workerDeadlineEffect('AGENT_BUILD', Math.max(1, worker.tries));
      if (effect.kind === 'REENQUEUE') {
        const again = await this.host.store.enqueueAgain(run, PHOTO_MODEL_SCULPT_DEADLINE_SECONDS);
        if (!again) return 'lost';
        await this.enqueueSculpt(run, last.build, again.wait, again.tries, pending.language);
        return 'waiting-worker';
      }
      // The second deadline: the agent hears about it, the round goes on (spec §5.7).
      entry = { ...entry, status: 'TIMED_OUT' };
      block = errorResult(pending.toolUseId, TEXT.buildTimedOut);
    }

    const loaded = await this.loadTranscript(run, work.seq, work.transcriptSha, work.after, null);
    if ('outcome' in loaded) return loaded.outcome;
    const uses = pendingToolUses(loaded.transcript);
    if (!uses || !uses.some((use) => use.id === pending.toolUseId)) return this.host.fail(run, 'INTERNAL');
    if (sc3(run)) {
      if (pending.responses) entry = { ...entry, responses: pending.responses };
      // OC-20 C10: two builds in a row failed the same way in a round that cannot escalate: one line, once per round.
      const before = work.buildLog.filter((each) => !each.calculation).at(-1);
      // OC-27 §5.0f (`sc-4c`): never after a Python failure (a program's own error: separate solids do not fix it; paid run
      // 5e548f91 got the line after a helper's ValueError and a TypeError).
      const pythonFailed = sc4c(run) && entry.status === 'PYTHON_FAILED';
      // OC-29 A2 (`sc-4c`): two failures of one kind never escalate, so any round gets the line (the same kind: status and class).
      const sameWay = sc4c(run) ? before !== undefined && buildFailureKind(before) !== null && buildFailureKind(before) === buildFailureKind(entry) : before?.errorClass === entry.errorClass;
      const cannotEscalate = sc4c(run) || !mayEscalate(work.tier ?? AGENT_DEFAULT_TIER) || work.escalation || isPrecisionRevision(work.revision);
      // OC-33 (`sc-5g`): what the round's one calculation gave, and that it was the one.
      if (entry.calculation && block.type === 'tool_result') block = { ...block, content: [...block.content, { type: 'text', text: SC5G_TEXT.calculated }] };
      if (entry.errorClass && !entry.calculation && !pythonFailed && sameWay && cannotEscalate && !gates.splitHinted && block.type === 'tool_result') {
        block = { ...block, content: [...block.content, { type: 'text', text: GATE_TEXT.splitSolids }] };
        gates = { ...gates, splitHinted: true };
      }
    }
    const results = await this.turnResults(run, claim, work, uses, new Map([[pending.toolUseId, block]]), loaded.transcript);
    if (!Array.isArray(results)) return results;
    const change: Partial<DetailedWork> = {
      buildLog: [...work.buildLog, entry].slice(-64), ...(built ? { lastBuilt: attempt } : {}), ...(passed ? { lastPassing: attempt } : {}), ...(sc3(run) ? { gates } : {}),
    };
    return this.commitTurn(run, claim, work, loaded.transcript, results, uses[0]!.id, change, 'AGENT', tier);
  }

  /**
   * OC-27 `sc-4c` (§5.0c C, architect item 7): the table's rows declared curved or soft read on a build (`formChecks`): a row
   * naming a piece on that piece (`glb`, as built), any other on its part as its pieces make it up (`view`). Lines only; a
   * GLB that cannot be read, or a fault, is one "not read" line (a log warning for the fault), never a failed run.
   */
  /**
   * OC-27 §5.0c B: the helper notes of a build's `script.forma` (`helperNotes`). A script that cannot be read gives none: the
   * shape is then checked against the table, as for a part built without named() (lines only, so never a reason to fail).
   */
  private async helperNotesOf(run: ClaimedRun, attempt: PhotoModelSculptAttempt): Promise<Map<string, HelperNote>> {
    const file = await this.get(run, photoModelSculptOutputKey(run.id, run.round.id, { build: attempt.build, wait: attempt.wait, tries: attempt.tries }, 'script.forma'));
    if (file === 'UNAVAILABLE' || file === 'MISSING') {
      this.host.log.warn(`Photo model: run ${run.id} build ${attempt.build}: its script could not be read for the helper notes (${file}).`);
      return new Map();
    }
    return helperNotes(file.toString('utf8'));
  }

  /**
   * OC-27 `sc-4b`: the embedding probe on a build (`embeddingProbe`; `pieces`, the build's parts that are pieces of a part). Review
   * of step 2: as the shape read (`formsOf`), an error inside it is logged and read as a probe that could not be made (null).
   */
  private embeddingOf(run: ClaimedRun, build: number, glb: Uint8Array | null, report: PhotoModelSculptReport, pieces: ReadonlySet<string>): EmbeddingProbe | null {
    try {
      return embeddingProbe(glb, partMaterialClasses(report, glbMaterialColours(glb)), pieces);
    } catch (error) {
      this.host.log.warn(`Photo model: run ${run.id} build ${build}: the embedding probe could not be made (${error instanceof Error ? error.name : 'error'}).`);
      return null;
    }
  }

  /**
   * OC-27 D (§5.0h, `sc-4e`): a build's outline over the front photo from the table's front camera, drawn now (its bytes go to
   * the round's image cache) and referenced by the camera's numbers, so every later resolve re-draws the same image. Never a
   * failed run: a build file that cannot be read or an outline that cannot be drawn is a reason (one line, a log warning).
   */
  private async overlayOf(run: ClaimedRun, claim: C, work: DetailedWork, attempt: { build: number; wait: string; tries: number }, glb: Uint8Array | null, camera: FrontCamera)
    : Promise<{ ref: ImageRef } | { why: string } | { outcome: PhotoModelRowOutcome }> {
    if (!glb) return { why: 'the build file could not be read' };
    const frames = await this.framesOf(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    const stored = frames[camera.photo];
    const size = this.photoSizes(claim, work)[camera.photo];
    if (!stored || !size || !(size.width > 0) || !(size.height > 0)) return { why: `photo ${camera.photo} could not be read` };
    const cam = [camera.yawDeg, camera.pitchDeg, camera.rollDeg, camera.focal, camera.at.x, camera.at.y, camera.at.z];
    try {
      const drawn = await renderOverlay(stored, glb, overlayCameraOf(cam, size.width / size.height), { W: work.size.width * 1000, D: work.size.depth * 1000, H: work.size.height * 1000 }, size);
      if ('why' in drawn) return drawn;
      const ref: ImageRef = { kind: 'overlay', build: attempt.build, wait: attempt.wait, tries: attempt.tries, photo: camera.photo, cam, sha: drawn.sha256 };
      claim.agent!.images.set(JSON.stringify(ref), { mediaType: 'image/jpeg', data: drawn.jpeg.toString('base64') });
      this.host.log.log(`Photo model: run ${run.id} build ${attempt.build}: outline over photo ${camera.photo} drawn (${drawn.jpeg.length} bytes, camera ${camera.rmsMm} mm).`);
      return { ref };
    } catch (error) {
      this.host.log.warn(`Photo model: run ${run.id} build ${attempt.build}: the outline could not be drawn (${error instanceof Error ? error.name : 'error'}).`);
      return { why: 'it could not be drawn' };
    }
  }

  /**
   * OC-30 step 4 (`sc-5a`): V1 on a build (`agent-v1.ts`): its raw parts (pieces apart), the parts the round's earlier builds
   * showed, the reviewed build's parts once its review ended. A GLB that cannot be read, or a fault, is "not read" (a log warning
   * for the fault), never a failed run. `familyNames`: the round's materials are named by family (material selection), so glass is read so.
   */
  private v1Of(run: ClaimedRun, build: number, glb: Uint8Array | null, report: Pick<PhotoModelSculptReport, 'parts'>, gates: GateState, familyNames = false): V1Result {
    const seenBefore = new Map((gates.seen ?? []).map((entry) => [entry.part, entry.build] as const));
    try {
      const meshes = glb ? glbPartMeshes(glb) : null;
      const groups = gates.table ? pieceGroups(report.parts, gates.table.parts.map((row) => row.part)) : [];
      const reviewed = gates.reviewed?.named !== undefined ? { build: gates.reviewed.build, parts: gates.reviewed.parts, named: gates.reviewed.named, lined: gates.reviewed.lined === true } : null;
      return v1Check(build, {
        meshes, transparent: familyNames ? glbTransparentParts(glb, (name, alpha, roughness) => isSeeThroughName(name, looksGlassy(alpha, roughness))) : glbTransparentParts(glb), seenBefore, reviewed, partOf: new Map(groups.flatMap((group) => group.pieces.map((piece) => [piece, group.part] as const))),
        same: sameLoosely, text: SC5A_TEXT,
      }, partVisibility, twinRead);
    } catch (error) {
      this.host.log.warn(`Photo model: run ${run.id} build ${build}: the V1 checks could not be read (${error instanceof Error ? error.name : 'error'}).`);
      return { lines: [], entry: { hidden: [], others: 0, twins: [], unread: true }, sight: null, seen: seenBefore, dropped: 0 };
    }
  }

  /**
   * OC-27 §5.0g (`sc-4d`): the table's joints read on a build, its parts found as the shape read finds a row's (architect review:
   * the raw meshes, a part's pieces read piece by piece, a joined member's part, a loose name). A GLB that cannot be read, or a
   * fault, is null (one "not read" line, a log warning for the fault), never a failed run.
   */
  private jointsOf(run: ClaimedRun, build: number, table: MeasureTable, glb: Uint8Array | null, report: Pick<PhotoModelSculptReport, 'parts' | 'merged'>): JointResult[] | null {
    if (!table.joints || table.joints.length === 0) return [];
    try {
      const raw = glb ? glbPartMeshes(glb) : null;
      if (!raw) return null;
      const kept = new Map(report.merged.flatMap((group) => group.members.map((member) => [member, group.keep] as const)));
      const groups = pieceGroups(report.parts, table.parts.map((row) => row.part));
      const find = jointParts(raw, groups, kept, sameLoosely);
      // OC-30 step 0 (`sc-4f`, S0.6): batch 1's false alarms (a part between, a sloped body's far end, a name no part answers to).
      // OC-30 step 4 (`sc-5a`): and the footprint and hidden-end rules.
      return jointChecks(table.joints, find, sc4f(run) ? { sc4f: true, parts: find.all, ...(sc5a(run) ? { sc5a: true } : {}) } : {});
    } catch (error) {
      this.host.log.warn(`Photo model: run ${run.id} build ${build}: the joints could not be read (${error instanceof Error ? error.name : 'error'}).`);
      return null;
    }
  }

  private formsOf(run: ClaimedRun, build: number, table: MeasureTable, glb: Uint8Array | null, view: { report: Pick<PhotoModelSculptReport, 'merged'>; glb: Uint8Array | null },
    notes: ReadonlyMap<string, HelperNote> = new Map()): { forms: PartForm[]; lines: string[] } {
    if (!table.parts.some(declaresForm)) return { forms: [], lines: [] };
    try {
      const raw = glb ? glbPartMeshes(glb) : null;
      const united = view.glb ? glbPartMeshes(view.glb) : null;
      if (!raw || !united) return { forms: [], lines: [SC4C_TEXT.formUnreadable] };
      const kept = new Map(view.report.merged.flatMap((group) => group.members.map((member) => [member, group.keep] as const)));
      const forms = formChecks(table.parts, raw, united, kept, sameLoosely, notes);
      const checks = forms.flatMap((form) => form.checks);
      this.host.log.log(`Photo model: run ${run.id} build ${build}: shape ${checks.length} read, ${checks.filter((check) => check.ok === false).length} differ, `
        + `${checks.filter((check) => check.ok === null).length} not read, ${checks.filter((check) => check.helperMm !== undefined).length} against a helper note (${notes.size} notes); flat-area share ${forms.map((form) => `${form.part} ${form.flatShare ?? '-'}`).join(', ') || 'none'}.`);
      return { forms, lines: formLines(forms, true) };
    } catch (error) {
      this.host.log.warn(`Photo model: run ${run.id} build ${build}: the shape could not be read (${error instanceof Error ? error.name : 'error'}).`);
      return { forms: [], lines: [SC4C_TEXT.formUnreadable] };
    }
  }

  /**
   * A built model as the agent reads it: the three previews, the report, the size against the declared one, the union.
   * OC-27 `sc-4b` (`plan`): the previews are clay, the parts are never joined, and the contact line has no "must touch or overlap".
   */
  private builtResult(
    id: string, attempt: PhotoModelSculptAttempt, report: PhotoModelSculptReport, geometry: GeometryCheck, size: { width: number; depth: number; height: number }, drift: RevisionDrift | null = null,
    extra: readonly string[] = [], plan = false,
  ): StoredUserBlock {
    const content: StoredResultPart[] = report.previews.map((preview) => ({ type: 'image', ref: { kind: 'preview', build: attempt.build, wait: attempt.wait, tries: attempt.tries, view: preview.view } }));
    const box = (part: PhotoModelSculptReport['parts'][number]): string =>
      `x ${mm(part.bboxMin[0])}..${mm(part.bboxMax[0])}, y ${mm(part.bboxMin[1])}..${mm(part.bboxMax[1])}, z ${mm(part.bboxMin[2])}..${mm(part.bboxMax[2])}`;
    const lines = [
      plan ? SC4B_TEXT.rendered(report.previews.map((preview) => preview.view)) : `forma OK. Renders: ${report.previews.map((preview) => preview.view).join(', ') || 'none'} (front looks at the front, the -Y side).`,
      `Parts (${report.parts.length}), mm:`,
      ...report.parts.map((part) => `- ${part.name} [${part.material ?? 'no material'}]: ${part.tris} tris, WT=${part.watertight ? 'ok' : 'NO'}, NM=${part.nonManifoldEdges}, ${box(part)}`),
      `Triangles: ${report.tris}.`,
      plan ? SC4B_TEXT.parts
        : report.union === 'MERGED' ? `Joined same-material overlapping parts: ${report.merged.map((group) => `${group.keep} <- ${group.members.filter((member) => member !== group.keep).join(', ')}`).join('; ')}.`
          : report.union === 'KEPT_SEPARATE' ? 'Overlapping parts of one material were NOT joined; join them with add() in your script.' : 'No overlapping same-material parts.',
      ...(report.findings.length > 0 ? [`Findings: ${report.findings.map((finding) => `${finding.code}${finding.part ? ` ${finding.part}` : ''} (${finding.severity})`).join('; ')}`] : []),
      ...(report.notes.length > 0 ? [`Notes: ${report.notes.join(' | ')}`] : []),
      geometry.deltas ? `Model size minus declared size: W ${mm(geometry.deltas.widthMm)} mm, D ${mm(geometry.deltas.depthMm)} mm, H ${mm(geometry.deltas.heightMm)} mm.` : 'The model file could not be measured.',
      ...(geometry.failures.length > 0 ? [`Must be fixed before finish:\n- ${geometry.failures.join('\n- ')}`] : []),
      ...(drift ? [driftText(drift), ...(driftWithinLimit(drift) ? [] : [`Must be fixed before finish:\n- ${driftFailures(drift, null).join('\n- ')}`])] : []),
      `Declared size W ${mm(size.width * 1000)} D ${mm(size.depth * 1000)} H ${mm(size.height * 1000)} mm. ${plan ? SC4B_TEXT.contact : 'Fix any NEAR_GAP/DISJOINT contact finding: parts must touch or overlap.'}`,
      ...extra,
    ];
    content.push({ type: 'text', text: cut(lines.join('\n'), RESULT_TEXT_MAX) });
    return { type: 'tool_result', tool_use_id: id, content };
  }

  /**
   * One try's `report.json`, held to the build, wait and try it is read for (`parsePhotoModelSculptReport`: a report that
   * names another build, wait or try is no answer), and, for a built model, the facts of its `out.glb`.
   */
  private async readBuild(run: ClaimedRun, attempt: PhotoModelSculptAttempt, declared: { width: number; depth: number; height: number }): Promise<BuildRead> {
    const expected = { build: attempt.build, wait: attempt.wait, tries: attempt.tries };
    const raw = await this.get(run, photoModelSculptOutputKey(run.id, run.round.id, expected, 'report.json'));
    if (raw === 'UNAVAILABLE') return { outcome: await this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE') };
    if (raw === 'MISSING') return { missing: true };
    let value: unknown;
    try { value = JSON.parse(raw.toString('utf8')); } catch { return { missing: true }; }
    const report = parsePhotoModelSculptReport(value, expected);
    if (!report) return { missing: true };
    let glb: Buffer | null = null;
    if (report.status === 'BUILT') {
      const file = await this.get(run, photoModelSculptOutputKey(run.id, run.round.id, expected, 'out.glb'));
      if (file === 'UNAVAILABLE') return { outcome: await this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE') };
      glb = file === 'MISSING' ? null : file;
    }
    const facts = glb ? glbFacts(glb) : null;
    return { report, facts, glb, geometry: geometryCheck(report, facts, declared) };
  }

  // -------------------------------------------------------------------------------------------------------- AGENT_CHECK

  /** The `check` tool: the reviewer's first message (the overviews, the last build's previews, its task) as `c<j>-0`, then AGENT_CHECK. */
  private async startCheck(run: ClaimedRun, claim: C, work: DetailedWork, size: { width: number; depth: number; height: number }, toolUseId: string, build: PhotoModelSculptAttempt, turns?: 1 | 2): Promise<AgentStepResult> {
    const j = work.checksUsed + 1;
    // Part A5 review (2): in a revision the reviewer gets a neutral line naming the parts this build changed against the base
    // on purpose (the drift's names, never the vendor's sentence); differences it names for them do not escalate.
    let onPurpose: string[] | undefined;
    // OC-20 C7.2 (`sc-3`): the reviewer answers part by part, for the checked build's parts (and sees the agent's table).
    const gated = sc3(run);
    let report: PhotoModelSculptReport | null = null;
    // OC-21 A3: the checked build's thickness, measured through the model; its differences go to the reviewer and join its answer.
    let measured: PartThickness[] | null = null;
    // OC-23: the checked build's top and bottom widths (the reviewer's), and its taper differences against the table.
    let glb: Uint8Array | null = null;
    if (work.revision || gated) {
      const read = await this.readBuild(run, build, size);
      if ('outcome' in read) return read.outcome;
      report = 'missing' in read ? null : read.report;
      if (gated && !('missing' in read)) {
        measured = partThicknesses(read.glb);
        glb = read.glb;
      }
      if (work.revision) {
        const drift = report ? this.driftOf(run, work, report) : null;
        onPurpose = drift ? [...drift.changed, ...drift.added, ...drift.removed] : [];
      }
    }
    const gates = work.gates ?? emptyGates();
    // OC-27 `sc-4b`: the reviewer judges parts, so a part's pieces are one part in its list, widths and code differences.
    const view = report ? checkView(run, report, glb, gates.table) : null;
    const parts = gated && view ? view.report.parts.map((part) => ({ name: part.name, material: part.material, min: part.bboxMin, max: part.bboxMax })) : null;
    const thick = measured && view ? thicknessDeltas(gates.table?.thickness ?? [], measured.filter((part) => !view.pieces.has(part.part)), view.report).differences : [];
    const tapers = gated && view && gates.table && !work.revision ? taperDeltas(gates.table.parts, view.glb, view.report)?.differences ?? [] : [];
    // Taper differences first (at most four), then thickness: eight in all, as `CheckState.code` keeps them.
    const code = [...tapers.slice(0, 4), ...thick].filter((entry) => !onPurpose || onPurpose.includes(entry.part)).slice(0, 8);
    const widths = gated && view ? partWidths(view.glb, view.report) ?? undefined : undefined;
    // OC-27 §5.0g (`sc-4d`): the joints the code read as not met on the reviewed build (its log entry), as questions.
    const unmetJoints = sc4d(run) && gated && !work.revision
      ? jointsUnmet(jointResultsOf(work.buildLog.find((entry) => entry.build === build.build)?.joints)).map((result) => jointLine(result)).filter((line): line is string => line !== null) : [];
    const thickness = measured ? measured.filter((part) => part.plate && !view?.pieces.has(part.part)).map((part) => ({ part: part.part, mm: part.mm, axis: part.axis })) : undefined;
    const content: StoredUserBlock[] = [];
    for (const [position, index] of work.photoPlan.photos.entries()) {
      content.push({ type: 'text', text: `Photo ${index}:` }, { type: 'image', ref: { kind: 'photo', i: index }, ...(position === work.photoPlan.photos.length - 1 ? { fixed: true as const } : {}) });
    }
    // OC-30 step 5 (`sc-5b`): the photos and the questions, nothing of the build, the table or the product's name.
    const closed = closedReview(run, work);
    if (!closed) for (const view of PHOTO_MODEL_PREVIEW_VIEWS) {
      content.push({ type: 'text', text: `Model render ${view}:` }, { type: 'image', ref: { kind: 'preview', build: build.build, wait: build.wait, tries: build.tries, view } });
    }
    // OC-27 D (§5.0h, `sc-4e`): the reviewed build's outline over the front photo, with what its camera is worth.
    const camera = gates.table?.camera;
    if (sc4e(run) && gated && !work.revision && camera && !closed) {
      const drawn = await this.overlayOf(run, claim, work, build, glb, camera);
      if ('outcome' in drawn) return drawn.outcome;
      if ('ref' in drawn) content.push({ type: 'text', text: SC4E_TEXT.reviewer(camera.photo, camera.rmsMm) }, { type: 'image', ref: drawn.ref });
    }
    if (closed) content.push({ type: 'text', text: reviewQuestionsText() });
    else content.push({ type: 'text', text: reviewerTaskText(size, onPurpose, sc2(run), parts ? {
      parts, table: gates.table ? tableText(gates.table) : null, ...(thickness ? { thickness } : {}), ...(widths ? { widths } : {}), code: code.map((entry) => `${entry.part}: the model is ${entry.model}; expected ${entry.fix}`),
      ...(unmetJoints.length > 0 ? { joints: unmetJoints } : {}),
    } : null, sc4b(run), sc4c(run), sc4f(run), turns) });
    const transcript: Transcript = { v: TRANSCRIPT_VERSION, seq: 0, messages: [{ role: 'user', content }] };
    const written = await this.writeTranscript(run, claim, transcript, TRANSCRIPT_WORDS.start, null, j);
    if ('outcome' in written) return written.outcome;
    const next: DetailedWork = {
      ...work, noToolTurns: 0, ...(gated ? { gates: { ...withoutReviewed(gates), checkedBuild: build.build, ...(sc5a(run) && !work.revision && gates.lastSight?.build === build.build ? { reviewed: { build: build.build, parts: gates.lastSight.parts } } : {}) } } : {}),
      check: {
        j, seq: 0, transcriptSha: written.sha256, after: written.after, toolUseId, calls: 0, ...(onPurpose ? { onPurpose } : {}),
        ...(closed ? { maxCalls: 1 } : turns ? { maxCalls: turns } : sc4f(run) ? { maxCalls: Math.max(AGENT_REVIEW_MIN_CALLS_SC4F, reviewCapOf(run, agentTierOf(run, work) ?? AGENT_TIERS.COMPLEX)) } : {}), ...(parts && !closed ? { parts: parts.map((part) => part.name).slice(0, AGENT_MAX_PARTS) } : {}),
        ...(code.length > 0 ? { code } : {}),
      },
      ...(turns ? { control: { ...(work.control ?? newRunControl()), review: { turns } } } : {}),
    };
    return this.advance(run, 'AGENT_CHECK', next, guardOf(work));
  }

  /** One action of the reviewer's conversation: a paid call, its zooms, or its end (the check's tool result, then AGENT). */
  private async check(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    const work = detailedWorkOf(run.work);
    const tier = work ? agentTierOf(run, work) : null;
    const size = work?.size;
    const state = work?.check;
    if (!work || !tier || !size || !state) return this.host.fail(run, 'INTERNAL');
    const yielded = await this.yieldIfDue(run, claim);
    if (yielded) return yielded;
    const loaded = await this.loadTranscript(run, state.seq, state.transcriptSha, state.after, state.j);
    if ('outcome' in loaded) return loaded.outcome;
    const { transcript } = loaded;
    const uses = pendingToolUses(transcript);
    const maxCalls = state.maxCalls ?? (sc4c(run) ? AGENT_REVIEW_MAX_CALLS_SC4C : AGENT_REVIEW_MAX_CALLS);
    const lean = leanRules(run, work);
    // OC-30 step 0 (S0.4): the reviewer's lean rules (Sonnet, medium, the refused review's Opus fallback) in an sc-4f round too.
    const leanReview = lean || sonnetReview(run, work);
    // OC-33 (`sc-5g`): the review was planned with its turns (`reviewTurns`); its last is made without tools and it is repaired once.
    const planned = controlled(run);
    // A reviewer failure never fails the round: the check's result says so, and the check still counts (spec §5.4).
    // OC-20: a reviewer asked once more that cannot answer again keeps its first answer; OC-29 (lean): an Opus review that
    // cannot answer keeps the Sonnet review's.
    const unavailable = (): Promise<AgentStepResult> => this.reviewFallback(run, claim, work, tier, state, transcript);

    if (uses !== null) {
      // OC-29 F (lean): the reviewer's last call is made without tools (`tool_choice: none`); should it still ask for a zoom,
      // nothing is run: its earlier answer (or the Sonnet review's) stands.
      if ((lean || sc4f(run)) && uses.length > 0 && state.calls >= maxCalls) {
        if (planned && !state.again) return this.askVerdict(run, claim, work, state, transcript, uses);
        return unavailable();
      }
      // The reviewer's answer: its zooms, or (no tool use) its difference list.
      if (uses.length === 0) {
        const last = transcript.messages.at(-1)!;
        const answer = last.role === 'assistant' ? textOf(last.content).trim() : '';
        if (planned && !isVerdict(answer) && !state.again) return this.askVerdict(run, claim, work, state, transcript, uses);
        if (sc3(run) && answer !== '') {
          // OC-20 C7.2: an answer that skips a part, or too few zooms, is asked once more (within the reviewer's calls and the reserve).
          // OC-29 C (`sc-4c`): asked again only with a call to zoom and one to answer left.
          const roomFor = sc4c(run) ? state.calls + 2 <= maxCalls : state.calls < maxCalls;
          const gaps = !state.asked && state.parts && state.parts.length > 0 && roomFor ? reviewerAnswerGaps(answer, state.parts, reviewerZooms(transcript)) : null;
          if (gaps && (await this.reserveHolds(run, work, tier, tier.reviewCallMicroUsd))) {
            const next = nextTranscript(transcript, { role: 'user', content: [{ type: 'text', text: gaps }] });
            const written = await this.writeTranscript(run, claim, next, TRANSCRIPT_WORDS.continue, null, state.j);
            if ('outcome' in written) return written.outcome;
            const saved: DetailedWork = { ...work, check: { ...state, seq: next.seq, transcriptSha: written.sha256, after: written.after, asked: true } };
            if (!(await this.host.store.saveWork(run, { ...saved }, { expect: guardOf(work) }))) return 'lost';
            return { next: { ...run, work: { ...saved } } };
          }
          return this.endReview(run, claim, work, tier, state, answer, transcript);
        }
        // OC-29 (lean): an Opus review with no answer keeps the Sonnet review's.
        if (leanReview && answer === '' && state.rereview) return unavailable();
        return this.endCheck(run, claim, work, tier, state, answer === '' ? TEXT.reviewUnavailable : reviewResultText(state.j, cut(answer, REVIEW_TEXT_MAX)), answer === '' ? null : reviewDifferences(answer, state.onPurpose));
      }
      const results: StoredUserBlock[] = [];
      // The cap counts zooms only: another tool's use is answered as unknown and takes no zoom's place.
      let zooms = 0;
      for (const use of uses) {
        if (use.name !== 'zoom') results.push(errorResult(use.id, TEXT.unknownTool));
        else if (++zooms > AGENT_MAX_ZOOMS_PER_TURN) results.push(errorResult(use.id, `At most ${AGENT_MAX_ZOOMS_PER_TURN} zooms in one turn.`));
        else {
          const zoom = await this.zoom(run, claim, work, use);
          if (typeof zoom === 'string') return zoom;
          results.push(zoom);
        }
      }
      // OC-29 C (`sc-4c`): the reviewer's next call is its last: it is told to answer (at the cap its first answer, if any, stands).
      const lastTurn = sc4c(run) && state.calls + 1 >= maxCalls ? [{ type: 'text' as const, text: SC4C_COST_TEXT.reviewerLastTurn }] : [];
      const next = nextTranscript(transcript, { role: 'user', content: [...results, ...lastTurn] });
      const written = await this.writeTranscript(run, claim, next, uses[0]!.id, null, state.j);
      if ('outcome' in written) return written.outcome;
      const saved: DetailedWork = { ...work, check: { ...state, seq: next.seq, transcriptSha: written.sha256, after: written.after } };
      if (!(await this.host.store.saveWork(run, { ...saved }, { expect: guardOf(work) }))) return 'lost';
      return { next: { ...run, work: { ...saved } } };
    }

    if (state.calls >= maxCalls) return unavailable();
    // OC-20 C10 (`sc-3`): the reviewer never spends the round's finish reserve.
    if (sc3(run) && !planned && !(await this.reserveHolds(run, work, tier, state.calls === 0 ? tier.reviewStartMicroUsd : tier.reviewCallMicroUsd))) return unavailable();
    // OC-20 C7.3 (`sc-3`, the owner's tier change): the reviewer's own model and effort (Opus medium when Sonnet builds).
    // OC-27 D1: the look-ahead, which may make a long call at today's limits (`fitCall`).
    // OC-29 (lean): one fixed effort per reviewer conversation, medium; a SIMPLE or MODERATE round's review on Sonnet, its Opus
    // review after a Sonnet one with many differences on Opus (`leanReviewerTier`, owner decision 2).
    // OC-30 step 0 (S0.4, code review): an sc-4f lean round moves only a SIMPLE or MODERATE review to Sonnet (`sc4fLeanReviewerTier`).
    const closed = closedReview(run, work);
    const chosenRow = closed ? closedReviewerTier(tier, work) : lean ? leanReviewerTier(tier, work, state.rereview !== undefined) : sonnetReview(run, work) ? sc4fLeanReviewerTier(tier, work, state.rereview !== undefined)
      : sc3(run) ? reviewerTierOf(tier) : tier;
    const reviewRow = planned ? controlReviewerTier(chosenRow, work) : chosenRow;
    // OC-33 (`sc-5g`): priced at a review's own prompt; a crossed ceiling ends the review, not the round (the agent's next call decides that).
    const fittedReview = await this.fitCall(run, 'capture-review', reviewRow, planned ? REVIEW_LOOK_AHEAD_TOKENS : undefined, planned ? unavailable : undefined);
    if ('outcome' in fittedReview) return fittedReview.outcome;
    const reviewTier = fittedReview.tier;
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return ended;
    const resolved = await this.resolve(run, claim, work, transcript.messages);
    if ('outcome' in resolved) return resolved.outcome;
    const reviewLimits = roundImageLimits(run.promptVersion, transcript.messages);
    if (!toolResultsComplete(transcript.messages) || !withinConverseLimits(resolved.messages, resolved.images, reviewLimits.maxImages) || resolved.imageDataChars > reviewLimits.maxChars) return unavailable();
    // OC-33 (`sc-5g`): a planned call is not stopped by the round's budget (its start was); the product's cap and the call cap hold.
    const noted = await this.note(run, claim, work, planned ? { ...tier, budgetMicroUsd: tier.budgetMicroUsd + REVIEW_OVER_BUDGET_MICRO_USD } : tier);
    if ('outcome' in noted) return noted.outcome;
    // The round's budget, the product's cap or the call cap: no review; AGENT then decides what the round does.
    if ('stop' in noted) return unavailable();
    run = noted.run;

    claim.agent!.paidCalls += 1;
    let result: AiConverseResult;
    try {
      // OC-29 F (lean, architect review): the reviewer's last call may not zoom. `tool_choice: none` (the claude-api skill: on
      // Opus 5.5 and Sonnet 5.5 forced `any`/`tool` return a 400, "`{type: \"none\"}` is unaffected") keeps the tools and the
      // system cache; it re-writes the messages cache once ("`tool_choice`, images: Tools cache Yes, System cache Yes, Messages
      // cache No").
      // OC-27 §5.0i (`sc-4f`): the review's last call always answers, so a review cut by its reserved cap still gives a verdict.
      // OC-30 step 0 (S0.2.4): and the call after which the round's calls left would no longer hold a rebuild and the finish margin.
      const lastCall = (lean || sc4f(run)) && (state.calls + 1 >= maxCalls || (sc4f(run) && !planned && reviewCapOf(run, tier) < 1));
      result = await this.converse(run, 'capture-review', reviewTier, closed ? REVIEW_SYSTEM_SC5B : REVIEWER_SYSTEM, reviewerTools(sc2(run)), resolved.messages, undefined, lastCall ? 'none' : undefined, work.dropThinking, reviewLimits);
    } catch (error) {
      if (error instanceof AiPrefixMismatchError && !work.dropThinking) return this.dropThinking(run, work, 'reviewer');
      if (!(error instanceof AiError)) {
        this.host.log.error(`Photo model: a review call of run ${run.id} failed outside the client: ${(error as Error)?.name ?? 'error'}`);
        return this.host.retryOrFail(run, 'INTERNAL');
      }
      this.logRefusal(run, 'reviewer', error);
      if (error instanceof AiNotSentError) return this.notSent(run, error);
      // OC-29 decision 2 (lean): a Sonnet review the model refused is given to Opus (nothing new may stop a review being made).
      if (leanReview && !closed && error.code === 'AI_REFUSAL' && this.rereviewMayStart(run, work, tier, state, transcript) && (await this.reserveHolds(run, work, tier, tier.reviewStartMicroUsd))) {
        return this.startRereview(run, claim, work, state, transcript, 'refused');
      }
      if (this.host.stopped() && error.code === 'AI_ABORTED') return (await this.host.store.release(run, { afterMs: 1000, countAttempt: false, code: error.code })) ? 'delayed' : 'lost';
      // OC-30 step 0 (`sc-4f`, S0.2.1): a call the model never answered is not counted.
      if (sc4f(run) && notAnsweredByModel(error.code)) return this.notAnswered(run, work, error);
      const effect = detailedAiFailureEffect(error.code, { cutOffs: work.cutOffs, transients: work.transients, ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) });
      // OC-33 (`sc-5g`): a call cut off, misshaped or lost is made once more; a crossed ceiling ends the review only.
      if (planned && effect.kind === 'WAIT_BUDGET') return unavailable();
      if (planned && !state.again && (effect.kind === 'CUT_OFF' || (effect.kind === 'RELEASE' && effect.transient) || ['AI_MAX_TOKENS', 'AI_INVALID_OUTPUT', 'AI_TIMEOUT', 'AI_PROVIDER_ERROR', 'AI_ABORTED'].includes(error.code))) {
        return this.repeatReviewCall(run, work, state, effect.kind === 'RELEASE' ? effect.afterMs : 0, error.code);
      }
      // OC-27 D1: the wait is priced at today's call (`shortCallOf`): a refused long call never waits where a 16k call fits.
      if (effect.kind === 'WAIT_BUDGET') {
        const waitTier = shortCallOf(reviewTier) ?? reviewTier;
        return this.waitForBudget(run, 'capture-review', waitTier.maxTokens, converseLookAhead(waitTier));
      }
      if (effect.kind === 'RELEASE' && !effect.transient) return (await this.host.store.release(run, { afterMs: effect.afterMs, countAttempt: false, code: error.code })) ? 'delayed' : 'lost';
      if (effect.kind === 'FAIL_ROUND') return this.host.fail(run, effect.code, effect.pauseEnrolmentMs);
      return unavailable();
    }
    if (result.content.length === 0) return planned && !state.again ? this.repeatReviewCall(run, work, state, 0, 'AI_INVALID_OUTPUT') : unavailable();
    const entry = this.callEntry('reviewer', reviewTier, result, result.content.flatMap((block) => (block.type === 'tool_use' ? [String(block.name)] : [])));
    this.logCall(run, entry, state.seq + 1);
    const answered = nextTranscript(transcript, { role: 'assistant', content: result.content });
    const written = await this.writeTranscript(run, claim, answered, null, result.callId, state.j);
    if ('outcome' in written) return written.outcome;
    const saved: DetailedWork = { ...work, calls: [...work.calls, entry].slice(-64), check: { ...state, seq: answered.seq, transcriptSha: written.sha256, after: written.after, calls: state.calls + 1 } };
    if (!(await this.twice(() => this.host.store.saveWork(run, { ...saved }, { freshAttempts: true, expect: guardOf(work) })))) return 'lost';
    return { next: { ...run, attempts: 0, work: { ...saved } } };
  }

  /** OC-33 (`sc-5g`): the review's one repair after an answer that is no verdict: asked for the JSON alone, in a call without tools. */
  private async askVerdict(run: ClaimedRun, claim: C, work: DetailedWork, state: CheckState, transcript: Transcript, uses: readonly ToolUse[]): Promise<AgentStepResult> {
    const next = nextTranscript(transcript, { role: 'user', content: [...uses.map((use) => errorResult(use.id, 'No zoom left.')), { type: 'text', text: SC5G_TEXT.verdictOnly }] });
    const written = await this.writeTranscript(run, claim, next, TRANSCRIPT_WORDS.continue, null, state.j);
    if ('outcome' in written) return written.outcome;
    // A turn is still planned (words in place of the zooms): that one answers, and the repair is kept (code review).
    const planned = state.maxCalls !== undefined && state.calls < state.maxCalls;
    const saved: DetailedWork = { ...work, check: { ...state, seq: next.seq, transcriptSha: written.sha256, after: written.after, ...(planned ? {} : { again: true as const, maxCalls: state.calls + 1 }) } };
    if (!(await this.host.store.saveWork(run, { ...saved }, { expect: guardOf(work) }))) return 'lost';
    return { next: { ...run, work: { ...saved } } };
  }

  /** OC-33 (`sc-5g`): the review's one repair after a call that gave no answer: the same call again, later when the provider was at fault. */
  private async repeatReviewCall(run: ClaimedRun, work: DetailedWork, state: CheckState, afterMs: number, code: string): Promise<AgentStepResult> {
    this.host.log.warn(`Photo model: run ${run.id} round ${run.round.id} check ${state.j}: a review call gave no answer (${code}); it is made once more.`);
    const saved: DetailedWork = { ...work, check: { ...state, again: true } };
    if (!(await this.host.store.saveWork(run, { ...saved }, { freshAttempts: true, expect: guardOf(work) }))) return 'lost';
    const next: ClaimedRun = { ...run, attempts: 0, work: { ...saved } };
    if (afterMs === 0) return { next };
    return (await this.host.store.release(next, { afterMs, countAttempt: false, code })) ? 'delayed' : 'lost';
  }

  /** The reviewer is done (or could not be asked): `text` is the check's tool result in the agent's conversation; then AGENT. */
  private async endCheck(run: ClaimedRun, claim: C, work: DetailedWork, tier: AgentTier, state: CheckState, text: string, differences: number | null = null, structural: number | null = null): Promise<AgentStepResult> {
    const loaded = await this.loadTranscript(run, work.seq, work.transcriptSha, work.after, null);
    if ('outcome' in loaded) return loaded.outcome;
    const uses = pendingToolUses(loaded.transcript);
    if (!uses || !uses.some((use) => use.id === state.toolUseId)) return this.host.fail(run, 'INTERNAL');
    const results = await this.turnResults(run, claim, work, uses, new Map([[state.toolUseId, textResult(state.toolUseId, text)]]), loaded.transcript);
    if (!Array.isArray(results)) return results;
    // OC-20 C8 (`sc-3`): a review that lists differences: the next build needs a zoom after it.
    const claims = differences !== null && differences > 0 ? { j: state.j, count: differences } : null;
    const review = work.control?.review;
    if (controlled(run)) this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} check ${state.j}: planned ${review?.turns ?? '-'} turn(s), ${review?.verdict ? `a verdict with ${differences ?? 0} difference(s)` : 'NO VERDICT'}.`);
    const change: Partial<DetailedWork> = { checksUsed: state.j, ...(controlled(run) && work.control && review ? { control: { ...work.control, review: { ...review, verdict: review.verdict === true } } } : {}), ...(sc3(run) ? { gates: { ...(work.gates ?? emptyGates()), claims } } : {}) };
    return this.commitTurn(run, claim, work, loaded.transcript, results, uses[0]!.id, change, 'AGENT', tier, { j: state.j, differences, structural });
  }

  /**
   * OC-20 (`sc-3`): the reviewer's answer as the agent reads it: its overall-size differences dropped (C4: the declared size is
   * correct), counted part by part for escalation (C7.2, `reviewCount`).
   */
  private async endReview(run: ClaimedRun, claim: C, work: DetailedWork, tier: AgentTier, state: CheckState, answer: string, transcript: Transcript | null = null): Promise<AgentStepResult> {
    if (closedReview(run, work)) return this.endClosedReview(run, claim, work, tier, state, answer);
    // OC-21 A3: the code's thickness differences join the reviewer's (counted for escalation and the verify gate as its own).
    const dropped = dropOverallSizeDifferences(answer).answer;
    const cleaned = state.code && state.code.length > 0 ? withCodeDifferences(dropped, state.code) : dropped;
    const count = reviewCount(cleaned, state.onPurpose);
    // OC-29 decision 2 (lean): a Sonnet review that lists many differences is reviewed again on Opus, in its own conversation;
    // the round (and its escalation) reads the Opus answer. Not when the round's budget cannot hold the Opus review's first
    // call over the finish reserve: the Sonnet answer stands.
    if (transcript && leanRules(run, work) && count !== null && count >= AGENT_LEAN_REREVIEW_DIFFERENCES && this.rereviewMayStart(run, work, tier, state, transcript)
      && (await this.reserveHolds(run, work, tier, tier.reviewStartMicroUsd))) {
      return this.startRereview(run, claim, work, state, transcript, count);
    }
    // OC-29 (lean): and how many are structural, when the answer says (`reviewStructural`; it does not today).
    // OC-30 step 0 (`sc-4f`, S0.3): the structural differences of the reviewed build (its parts), the only ones that escalate.
    // OC-30 step 4 (`sc-5a`): the parts the review named; V1's drift lists only changes it did not ask for.
    // An answer that does not read names nothing known: no drift is said for it (architect review).
    const reviewed = sc5a(run) ? work.gates?.reviewed : undefined;
    const parts = reviewed ? reviewNamedParts(cleaned) : null;
    const known = reviewed && parts ? { ...work, gates: { ...work.gates!, reviewed: { ...reviewed, named: parts } } } : work;
    // OC-33 (`sc-5g`): whether the reviewer itself gave a verdict (the code's differences are in `cleaned` either way).
    const review = controlled(run) ? known.control?.review : undefined;
    const named = review ? { ...known, control: { ...known.control!, review: { ...review, verdict: isVerdict(answer) } } } : known;
    return this.endCheck(run, claim, named, tier, state, reviewResultText(state.j, cut(agentReviewCopy(cleaned), REVIEW_TEXT_MAX)), count,
      // OC-33 (`sc-5g`): a review that did not zoom sends no round to Opus.
      controlled(run) && (work.control?.review?.turns === 1 || (transcript !== null && reviewerZooms(transcript) === 0)) ? 0 : sc4f(run) ? reviewStructuralSc4f(cleaned, state.parts ?? []) : reviewStructural(cleaned));
  }

  /**
   * OC-30 step 5 (`sc-5b`): the review's answers compared with the reviewed build. An answer that does not read is "review
   * unavailable"; a build that cannot be measured keeps the answers for the next one. Contradictions count for the verify gate
   * (`claims`) and name V1's parts (`reviewed.named`); they never escalate (structural 0): their false-alarm rate is not measured.
   */
  private async endClosedReview(run: ClaimedRun, claim: C, work: DetailedWork, tier: AgentTier, state: CheckState, answer: string): Promise<AgentStepResult> {
    const answers = parseReviewAnswers(answer);
    const reviewedBuild = work.gates?.checkedBuild;
    const build = work.lastBuilt;
    if (!answers || answers.length < CLOSED_REVIEW_MIN_ANSWERS || !work.size || !build || build.build !== reviewedBuild) {
      this.host.log.warn(`Photo model: run ${run.id} round ${run.round.id} check ${state.j}: the closed review's answer did not read.`);
      return this.endCheck(run, claim, work, tier, state, TEXT.reviewUnavailable);
    }
    const read = await this.readBuild(run, build, work.size);
    if ('outcome' in read) return read.outcome;
    const compared = this.comparedWith(run, build.build, 'missing' in read ? null : read.glb, answers);
    const found = compared?.filter((each) => each.verdict === 'contradict') ?? [];
    const entry = work.buildLog.find((each) => each.build === build.build);
    // The code's own differences join the result, as they join the old review's (thickness, tapers), with the joints not met.
    const code = [...(state.code ?? []).map((each) => `${each.part}: the model is ${each.model}; expected ${each.fix}`),
      ...jointsUnmet(jointResultsOf(entry?.joints)).map((result) => jointLine(result)).filter((line): line is string => line !== null)];
    const gates = work.gates!;
    const named = compared ? [...new Set([...found.flatMap((each) => each.parts), ...(state.code ?? []).map((each) => each.part)])] : null;
    const next: DetailedWork = {
      ...work, gates: { ...gates, answers, catalogue: REVIEW_CATALOGUE_VERSION, contradicted: found.map((each) => each.q), ...(gates.reviewed && named ? { reviewed: { ...gates.reviewed, named } } : {}) },
      buildLog: work.buildLog.map((each) => (each === entry && compared ? { ...each, reading: readingEntryOf(compared) } : each)),
    };
    const subjects = (verdict: Comparison['verdict']): string[] => (compared ?? []).filter((each) => each.verdict === verdict).map((each) => questionSubject(each.q));
    const text = compared ? SC5B_TEXT.result(state.j, {
      lines: found.slice(0, CLOSED_REVIEW_LINES_MAX).map(contradictionLine), more: Math.max(0, found.length - CLOSED_REVIEW_LINES_MAX), agree: subjects('agree').length, unread: subjects('unread'), cannotTell: subjects('cannot_tell'),
      unanswered: REVIEW_QUESTIONS.filter((question) => !answers.some((each) => each.q === question.id)).map((question) => questionSubject(question.id)), code,
    }) : SC5B_TEXT.notCompared(code);
    this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} check ${state.j}: closed review, ${answers.length} answers, ${compared ? `${found.length} contradict build ${build.build} (${found.map((each) => each.q).join(', ') || 'none'})` : 'the build was not measured'}.`);
    return this.endCheck(run, claim, next, tier, state, cut(text, REVIEW_TEXT_MAX), contradictedTopics(compared ?? []) + (state.code?.length ?? 0), 0);
  }

  /** OC-30 step 5 (`sc-5b`): a build against the review's answers; null when it cannot be measured (a bound, the file, or a fault: a log warning). */
  private comparedWith(run: ClaimedRun, build: number, glb: Uint8Array | null, answers: readonly ReviewAnswer[]): Comparison[] | null {
    try {
      const readings = glb ? buildReadings(glbPartMeshes(glb) ?? []) : null;
      if (readings) return compareAnswers(answers, readings);
      this.host.log.warn(`Photo model: run ${run.id} build ${build}: not measured for the review's answers (bound or file).`);
    } catch (error) {
      this.host.log.warn(`Photo model: run ${run.id} build ${build}: the review's answers could not be compared (${error instanceof Error ? error.name : 'error'}).`);
    }
    return null;
  }

  /** OC-29 decision 2 (lean): whether this review is a Sonnet one that may still be given to Opus (once a check). */
  private rereviewMayStart(run: ClaimedRun, work: DetailedWork, tier: AgentTier, state: CheckState, transcript: Transcript): boolean {
    // OC-27 §5.0i (`sc-4f`): the Opus review reserves its own calls from those left now, and is not started without one.
    return !state.rereview && (!sc4f(run) || reviewCapOf(run, tier) >= AGENT_REVIEW_MIN_CALLS_SC4F) && (sc4f(run) ? sc4fLeanReviewerTier(tier, work) : leanReviewerTier(tier, work)).model === AGENT_LEAN_REVIEWER_MODEL && transcript.seq + 1 <= PHOTO_MODEL_TRANSCRIPT_MAX_SEQ && transcript.messages[0]?.role === 'user';
  }

  /**
   * OC-29 decision 2 (lean): the Opus review: a newer seq of the check's transcript holding only its first message (the photos,
   * the renders and the task, as the Sonnet review had them), its calls counted from 0; `rereview.from` keeps the Sonnet
   * review's last transcript, whose answer stands when the Opus review cannot answer (`reviewFallback`).
   */
  private async startRereview(run: ClaimedRun, claim: C, work: DetailedWork, state: CheckState, transcript: Transcript, why: number | 'refused'): Promise<AgentStepResult> {
    const next: Transcript = { v: TRANSCRIPT_VERSION, seq: transcript.seq + 1, messages: [transcript.messages[0]!] };
    const written = await this.writeTranscript(run, claim, next, TRANSCRIPT_WORDS.rereview, null, state.j);
    if ('outcome' in written) return written.outcome;
    const { asked: _asked, ...rest } = state;
    const saved: DetailedWork = {
      ...work, check: { ...rest, seq: next.seq, transcriptSha: written.sha256, after: written.after, calls: 0, ...(sc4f(run) ? { maxCalls: controlled(run) ? state.maxCalls ?? 1 : Math.max(AGENT_REVIEW_MIN_CALLS_SC4F, reviewCapOf(run, agentTierOf(run, work) ?? AGENT_TIERS.COMPLEX)) } : {}), rereview: { from: { seq: state.seq, transcriptSha: state.transcriptSha, after: state.after } } },
    };
    if (!(await this.host.store.saveWork(run, { ...saved }, { expect: guardOf(work) }))) return 'lost';
    this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} check ${state.j}: the Sonnet review ${why === 'refused' ? 'was refused' : `listed ${why} differences`}; it is reviewed again on Opus.`);
    return { next: { ...run, work: { ...saved } } };
  }

  /**
   * A reviewer conversation that cannot answer (again): its own earlier answer when it was asked once more (OC-20), else, for
   * an Opus review after a Sonnet one (OC-29 lean), the Sonnet review's answer; else the review is unavailable.
   */
  private async reviewFallback(run: ClaimedRun, claim: C, work: DetailedWork, tier: AgentTier, state: CheckState, transcript: Transcript): Promise<AgentStepResult> {
    const earlier = sc3(run) && state.asked ? lastAnswer(transcript) : null;
    if (earlier) return this.endReview(run, claim, work, tier, state, earlier, transcript);
    if (state.rereview) {
      const from = state.rereview.from;
      const loaded = await this.loadTranscript(run, from.seq, from.transcriptSha, from.after, state.j);
      if ('outcome' in loaded) return loaded.outcome;
      const sonnet = lastAnswer(loaded.transcript);
      this.host.log.warn(`Photo model: run ${run.id} round ${run.round.id} check ${state.j}: the Opus review gave no answer; ${sonnet ? 'the Sonnet review\'s answer stands' : 'the review is unavailable'}.`);
      if (sonnet) return this.endReview(run, claim, work, tier, state, sonnet);
    }
    return this.endCheck(run, claim, work, tier, state, TEXT.reviewUnavailable);
  }

  /**
   * OC-20 C10: whether the round's budget still holds the finish reserve plus the reviewer call about to be made (`call`: the
   * first call of a check, or a later one) after its spend. A failed read does not stop the review.
   */
  private async reserveHolds(run: ClaimedRun, work: DetailedWork, tier: AgentTier, call: bigint): Promise<boolean> {
    const spent = await this.host.store.roundSpend(run, new Date(work.roundStartedAt)).catch(() => null);
    return spent === null || tier.budgetMicroUsd - spent >= tier.finishReserveMicroUsd + call;
  }

  // ------------------------------------------------------------------------------------------------------------- FINISH

  /**
   * The round ends with the build it has, or without one. From AGENT with a passing build: FINISH with that build (`forced`
   * says why the agent did not finish itself). From a build's or the reviewer's step: back to AGENT with the reason
   * (spec §17 item 38), which then comes here. Without a passing build: the round fails with `failCode`.
   */
  private async finishOrFail(run: ClaimedRun, work: DetailedWork, reason: string, failCode: string): Promise<AgentStepResult> {
    if (!work.lastPassing) return this.host.fail(run, failCode);
    const { check: _check, pendingBuild: _pending, forceFinish: _force, ...rest } = work;
    if (run.step !== 'AGENT') return this.advance(run, 'AGENT', { ...rest, forceFinish: /^[A-Z][A-Z0-9_]{1,63}$/.test(reason) ? reason : 'ENDED' }, guardOf(work));
    const { build, wait, tries } = work.lastPassing;
    // Part A5: a forced finish of a revision keeps the base's swatches (one whose material is gone is refused and recorded, as at any finish).
    const colourRegions = work.revision?.colourRegions ?? [];
    return this.advance(run, 'FINISH', {
      ...rest, finish: { build: { build, wait, tries }, swatches: work.revision?.swatches ?? [], evidence: [], summary: '', forced: reason, ...(colourRegions.length > 0 ? { colourRegions } : {}) },
    }, guardOf(work));
  }

  /**
   * FINISH: the chosen build's GLB as forma made it (the union applied), held to the loop's checks once more on the file
   * itself, written as the version's `build.glb` with its script and source beside it; the version; the existing render job.
   * Part A4 (spec §7): before it is written the GLB gets clearcoat by roughness and the accepted photo swatches with box
   * UVs (`finishGlb`, the builder's thread); the swatches are cut from the stored photos as `zoom` cuts them. A swatch the
   * guards refuse keeps the flat colour, and a finish that fails keeps the build's own GLB: `buildReport.finish` says which.
   */
  private async finish(run: ClaimedRun, claim: C): Promise<AgentStepResult> {
    const work = detailedWorkOf(run.work);
    const size = work?.size;
    const chosen = work?.finish;
    if (!work || !size || !chosen || !work.tier) return this.host.fail(run, 'INTERNAL');
    const entry = work.buildLog.find((candidate) => candidate.build === chosen.build.build && candidate.tries === chosen.build.tries);
    const language: PhotoModelSculptLanguage = entry?.language === 'python' ? 'python' : 'forma';
    const read = await this.readBuild(run, chosen.build, size);
    if ('outcome' in read) return read.outcome;
    if ('missing' in read || !read.glb || !read.facts || !read.geometry.ok || !read.geometry.deltas) return this.host.fail(run, 'DRAFT_UNUSABLE');
    const { report, facts, geometry } = read;
    // OC-27 `sc-4b`: held as the loop held it (a part's pieces as one part).
    const view = checkView(run, report, read.glb, work.gates?.table);
    if (!chosen.forced && finishInputFailures(chosen, view.report, this.photoSizes(claim, work)).length > 0) return this.host.fail(run, 'DRAFT_UNUSABLE');
    // Part A5: the drift check once more on the chosen build: its bound always, and with the agent's own finish its "changed" list.
    const drift = this.driftOf(run, work, report);
    if (drift && driftFailures(drift, chosen.forced ? null : chosen.changed ?? []).length > 0) return this.host.fail(run, 'DRAFT_UNUSABLE');

    const scriptBytes = await this.get(run, photoModelSculptOutputKey(run.id, run.round.id, chosen.build, 'script.forma'));
    const sourceBytes = language === 'python' ? await this.get(run, photoModelSculptSourceKey(run.id, run.round.id, chosen.build.build, 'source.py')) : null;
    if (scriptBytes === 'UNAVAILABLE' || sourceBytes === 'UNAVAILABLE') return this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE');
    if (scriptBytes === 'MISSING') return this.host.fail(run, 'DRAFT_UNUSABLE');
    let script: string;
    try { script = new TextDecoder('utf-8', { fatal: true }).decode(scriptBytes); } catch { return this.host.fail(run, 'DRAFT_UNUSABLE'); }

    // OC-21 B: the vendor's exact colours are set on their materials whatever the agent wrote (the finish gate is bounded; a forced finish skips it).
    // OC-21c (`sc-3`): a texture under its photo's minimum edge is recorded (`lowResolution`); it is applied all the same.
    // OC-25: a released metal part keeps the agent's colour and, as a pinned metal, takes no swatch and no clearcoat.
    // OC-27 B1 (`f2`, §4.2a): a swatch's reference is its pin, else this round's revised colour, else its colour regions.
    const { pins, metals: releasedMetals, revised } = this.finishReferences(run, work, report);
    // OC-30 step 2: the library materials as they were picked at the finish call; a finish the agent did not make picks here,
    // from the last regions and answers it gave. A material that cannot be read is left out: a paid round never fails for one.
    const selected = materialSelection(run, work) ? await this.libraryOfFinish(run, claim, work, read.glb!, report, chosen) : null;
    if (selected && 'outcome' in selected) return selected.outcome;
    const finished = await this.finishGlb(run, claim, read.glb!, chosen.swatches, pins, sc3(run) ? this.photoSizes(claim, work) : null, releasedMetals, work.finishVersion ?? 'f1',
      { revised, colourRegions: chosen.colourRegions ?? [], closeUps: closeUpPhotos(this.photoSlots(claim, work)), ...(selected ? { library: selected.entries, libraryVersion: work.library! } : {}) });
    if (!('glb' in finished)) return finished.outcome;
    const { glb, report: finishReport } = finished;
    if (glb.byteLength > PHOTO_MODEL_GLB_MAX_BYTES) return this.host.fail(run, 'BUILD_TOO_LARGE');
    const draftRegions = measuredColourRegions(chosen.colourRegions ?? [], finishReport);
    const n = 1 + Math.max(0, ...(await this.host.store.versionsOfRunUnscoped(run.id)).map((version) => version.n));
    // OC-22: the parts held to the mirror check (a later revision holds them too).
    const mirroredParts = sc3(run) ? this.symmetricNames(work, work.gates ?? emptyGates()) : [];
    // The set and the consent once more, and the lease, immediately before the files the API writes.
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return ended;
    if (!(await this.host.store.renew(run))) return 'lost';
    try {
      await this.host.storage.putPhotoModelBuild(run.id, n, glb);
    } catch {
      return this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE');
    }
    if (!(await this.put(run, photoModelVersionScriptKey(run.id, n, 'script.forma'), scriptBytes))) return this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE');
    if (sourceBytes && sourceBytes !== 'MISSING' && !(await this.put(run, photoModelVersionScriptKey(run.id, n, 'source.py'), sourceBytes))) return this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE');

    const version = await this.host.store.recordVersion(run, {
      // Closed keys, no `score` (plan rule 21). Never sent to a vendor.
      draft: {
        engine: 'DETAILED', tier: work.tier, materials: report.materials,
        swatches: chosen.swatches.map((swatch) => ({ material: swatch.material, photo: swatch.photo, x0: swatch.x0, y0: swatch.y0, x1: swatch.x1, y1: swatch.y1, widthMm: swatch.widthMm })),
        // OC-27 `sc-4a`: the colour regions, so a revision gives them again and its forced finish keeps them (absent: none);
        // under `f2` without those FINISH's measurement refused (OC-27 decision 1: left out; `finish.swatches[].measured` records why).
        ...(draftRegions.length > 0 ? { colourRegions: draftRegions.map((region) => ({ ...region })) } : {}),
        // OC-30 step 2: the release and the picks, whatever the finish could apply, so a revision keeps the materials.
        ...(selected ? { library: { version: work.library!, picks: selected.picks.map((pick) => ({ ...pick })), unreadable: selected.unreadable } } : {}),
        evidence: chosen.evidence.map((item) => ({ part: item.part, photos: item.photos })),
        merged: report.merged.map((group) => ({ keep: group.keep, members: group.members })), summary: chosen.summary,
      },
      frame: null,
      buildReport: {
        // Part A5: `wait` and `partBoxes` let a later revision find this build's previews and hold its parts (closed shapes).
        ok: true, engine: 'DETAILED', tier: work.tier, forced: chosen.forced, build: chosen.build.build, wait: chosen.build.wait, tries: chosen.build.tries, language,
        files: { script: 'script.forma', source: language === 'python' && sourceBytes !== 'MISSING' ? 'source.py' : null },
        // OC-27 `sc-4c` (§5.0c B): the helper prelude the chosen build's program ran with (its report's); absent: none.
        ...(report.prelude ? { prelude: report.prelude } : {}),
        triangles: facts.triangles, parts: facts.parts.length, bytes: glb.byteLength, sizeDeltasMm: geometry.deltas,
        calls: work.calls, builds: work.buildLog, escalations: work.escalation ? [{ ...work.escalation }] : [], roundCalls: run.roundCalls, checksUsed: work.checksUsed,
        classification: work.classification ? { by: work.classification.by, answered: work.classification.answered, features: [...work.classification.features], code: work.classification.code } : null,
        // OC-30 step 6 (`sc-5f`): the product boxes, what their masks said and which crops were sent. Numbers only; absent: not asked for.
        ...(work.perception ? { perception: selected?.off ? { ...work.perception, state: 'off' as const, code: selected.off } : work.perception } : {}),
        notes: report.notes, photoPlan: work.photoPlan, finish: finishReport, partBoxes: partBoxesOf(report), declaredSize: { ...size },
        // OC-27 (`sc-4a`): the agent's colour regions left out before FINISH, with why (one its measurement refused is in
        // `finish.swatches[].measured`). Absent: none.
        ...(chosen.droppedRegions && chosen.droppedRegions.length > 0 ? { colourRegionsDropped: chosen.droppedRegions.map((entry) => ({ ...entry, region: entry.region ? { ...entry.region } : null })) } : {}),
        // OC-20 (`sc-3` only): the gates' refusals and bypasses, and the accepted measurement table (closed shapes).
        ...(sc3(run) ? {
          gates: { refusals: { ...(work.gates?.refusals ?? {}) }, bypassed: { ...(work.gates?.bypassed ?? {}) }, zooms: work.gates?.zooms.n ?? 0, zoomedPhotos: work.gates?.zooms.photos.length ?? 0 },
          measurements: work.gates?.table ? {
            scales: work.gates.table.scales.length, profiles: work.gates.table.profiles.length, parts: work.gates.table.parts.map((row) => ({ ...row, photos: [...row.photos], ...(row.widths ? { widths: row.widths.map((reading) => ({ ...reading })) } : {}) })),
            thickness: work.gates.table.thickness.map((row) => ({ ...row })),
            // OC-30 step 0 (`sc-4f`, S0.7): what the table declared for the joints and the front camera (batch 1's summary misread both).
            ...(sc4f(run) ? {
              joints: work.gates.table.joints?.length ?? 0, marks: work.gates.table.marks?.length ?? 0,
              frontCamera: work.gates.table.camera ? { photo: work.gates.table.camera.photo, marks: work.gates.table.camera.marks, rmsMm: work.gates.table.camera.rmsMm } : null,
            } : {}),
          } : null,
          // OC-30 step 0 (`sc-4f`, S0.7): the finished build's joint verdicts, from its own log entry (not the last line of the round).
          ...(sc4f(run) ? { jointsChosen: jointCounts(jointResultsOf(work.buildLog.find((entry) => entry.build === chosen.build.build && entry.tries === chosen.build.tries)?.joints)) } : {}),
          // OC-30 step 4 (`sc-5a`): the finished build's V1 checks, from its own log entry (null: not read on it).
          ...(sc5a(run) ? { v1Chosen: v1EntryOf(work.buildLog.find((entry) => entry.build === chosen.build.build && entry.tries === chosen.build.tries)?.v1) } : {}),
          // OC-30 step 5 (`sc-5b`): the review's answers and the finished build against them (null: no review, or not measured).
          ...(closedReview(run, work) ? { reviewAnswers: work.gates?.answers ? { catalogue: REVIEW_CATALOGUE_VERSION, answers: work.gates.answers } : null, readingChosen: work.buildLog.find((entry) => entry.build === chosen.build.build && entry.tries === chosen.build.tries)?.reading ?? null } : {}),
          // OC-21: the chosen build's plate-like parts as measured through the model, and the vendor's exact colours with what FINISH set.
          thickness: (partThicknesses(read.glb) ?? []).filter((part) => part.plate).map((part) => ({ part: part.part, mm: part.mm, axis: part.axis, method: part.method })),
          colours: (work.colours ?? []).map((demand) => ({ hex: demand.hex, part: demand.part, metal: demand.metal, source: demand.source })),
          pinned: pins.map((pin) => ({ material: pin.material, parts: [...pin.parts], hex: pin.hex, applied: finishReport.pinned?.includes(pin.material) === true })),
          pinSplit: [...(finishReport.split ?? [])],
          // OC-25: every release that holds (a later revision reads it back), and which colour each colour-bearing part got and why.
          colourReleased: (work.colourReleases ?? []).map((release) => ({ ...release })),
          colourDecisions: this.colourDecisions(work, pins, finishReport.pinned ?? [], report, glbMaterialColours(glb)),
          // OC-22: the parts held to the mirror check (a later revision holds them too), as measured on the chosen build, and
          // a precision revision's model (the tier stays the classified one: a later revision reads `draft.tier`).
          symmetric: mirroredParts,
          symmetry: (symmetryDeltas(mirroredParts, view.glb, view.report)?.results ?? [])
            .map((result) => ({ part: result.part, axis: result.axis, worstMm: result.worstMm, toleranceMm: result.toleranceMm, ok: result.ok })),
          // OC-23: the table's tapered parts as measured on the chosen build (a first round's table only).
          tapers: work.gates?.table && !work.revision ? (taperDeltas(work.gates.table.parts, view.glb, view.report)?.results ?? [])
            .map((result) => ({ part: result.part, built: result.built, view: result.view, table: [...result.table], build: [...result.build], toleranceMm: result.toleranceMm, ok: result.ok })) : [],
          tierOverride: isPrecisionRevision(work.revision)
            ? { reason: 'GEOMETRY_PRECISION', model: AGENT_ESCALATED_TIER.model, effort: AGENT_ESCALATED_TIER.effort, words: [...(work.revision?.precision ?? [])] } : null,
        } : {}),
        // OC-33 (`sc-5g`): the round's run control: zoom turns, the calculator build, the review's plan and whether it gave a verdict.
        ...(work.control ? { runControl: { ...work.control } } : {}),
        revision: work.revision && drift ? {
          baseVersionId: work.revision.baseVersionId, baseN: work.revision.baseN, changed: chosen.forced ? null : chosen.changed ?? [],
          drift: { changed: drift.changed, added: drift.added, removed: drift.removed, differing: drift.differing, limit: drift.limit, countOnly: drift.countOnly, scaled: drift.scaled },
          // A5 review (3): a forced finish has no "changed" list; more than one differing part is then flagged for the admin
          // (`unnamed_drift` on the version row, `AdminPhotoModelVersionView.unnamedDrift`).
          unnamedDrift: chosen.forced !== null && drift.differing > 1,
        } : null,
      },
      checks: detailedCheckRows(facts, geometry.deltas!),
      frameShas: claim.set.frameShas,
      questions: [],
      renderDeadlineSeconds: PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render,
      script,
    });
    if (!version) return 'lost';
    if (version.n !== n) this.host.log.error(`Photo model: version ${version.id} got number ${version.n}, its build was written for ${n}; the render job will find no file.`);
    await this.host.enqueueRender(version.id);
    return 'waiting-worker';
  }

  // ------------------------------------------------------------------------------------------------ revision drift

  /**
   * Part A5: what a built report changed against the revision's base; null outside a revision round. OC-27 `sc-4b` (review of
   * step 2): base and build read as their pieces make up their parts, so the passed check, the finish call and FINISH's re-check
   * never count a re-swept edge's pieces as parts.
   */
  private driftOf(run: Pick<ClaimedRun, 'promptVersion'>, work: DetailedWork, report: PhotoModelSculptReport): RevisionDrift | null {
    return work.revision ? revisionDrift(work.revision.drift, partBoxesOf(report), work.size, sc4b(run)) : null;
  }

  /**
   * OC-22: the parts held to the mirror check: a first round's symmetric profiles; in a revision, the parts its finish named
   * and the base's mirrored parts (always: a profile reshaped inside the same box is not a drift; they were mirrored before).
   */
  /**
   * What FINISH holds a build's swatches to (`sc-3`): the vendor's exact colours (`colourPins`), the materials of released metal
   * parts (OC-25: no swatch, no clearcoat) and, for OC-27 B1's reference order (§4.2a correction 4), the materials of the parts
   * whose colour this round's revision released or changed (their declared colour is the swatch's target, ahead of a measured one).
   */
  private finishReferences(run: ClaimedRun, work: DetailedWork, report: PhotoModelSculptReport): { pins: ColourPin[]; metals: string[]; revised: string[] } {
    if (!sc3(run)) return { pins: [], metals: [], revised: [] };
    const pins = work.colours && work.colours.length > 0 ? colourPins(work.colours, report) : [];
    const metals = [...new Set((work.colourReleases ?? []).flatMap((release) => (release.part !== null && (release.metal ?? release.fromMetal) !== null ? partMaterials(release.part, report) : [])))];
    const revised = [...new Set(this.colourChanges(work).flatMap((release) => (release.part !== null ? partMaterials(release.part, report) : [])))];
    return { pins, metals, revised };
  }

  /** OC-25: this round's colour releases (those whose base is the round's own); none in a first round. */
  private colourChanges(work: DetailedWork): ColourRelease[] {
    const baseN = work.revision?.baseN;
    return baseN === undefined ? [] : (work.colourReleases ?? []).filter((release) => release.baseN === baseN);
  }

  /**
   * OC-25: which colour each part the vendor spoke of got, and why, as the build report keeps it (closed shapes): a pinned
   * exact colour (`PRODUCT`, `HINT` or `REQUEST`, with whether FINISH set it), and a released one (`REQUEST_LIGHTER`, …) with the
   * colour that no longer holds, the colour the agent gave the part's materials on the finished model, and whether it changed.
   */
  private colourDecisions(work: DetailedWork, pins: readonly ColourPin[], applied: readonly string[], report: PhotoModelSculptReport, materials: ReturnType<typeof glbMaterialColours>): unknown[] {
    const pinned = (work.colours ?? []).filter((demand) => demand.part !== null).map((demand) => ({
      part: demand.part, why: demand.source === 'request' ? 'REQUEST' : demand.source === 'hint' ? 'HINT' : 'PRODUCT', hex: demand.hex, metal: demand.metal,
      applied: pins.some((pin) => pin.hex === demand.hex && applied.includes(pin.material)),
    }));
    const released = this.colourChanges(work).map((release) => {
      const used = partColours(release.part, report, materials);
      return {
        part: release.part, why: `REQUEST_${release.shift}`, previous: release.from, metal: release.metal, used,
        met: colourShiftFailures([release], report, materials).length === 0,
      };
    });
    return [...pinned, ...released];
  }

  private symmetricNames(work: DetailedWork, gates: GateState): string[] {
    if (!work.revision) return tableSymmetricParts(gates.table);
    return [...new Set([...(gates.symmetric ?? []), ...(work.revision.symmetric ?? [])])].slice(0, 16);
  }

  /** Part A5: what `finish` of a revision round is refused for: no `changed` list, or a drift the list does not cover or the bound refuses. */
  private revisionFailures(run: ClaimedRun, work: DetailedWork, report: PhotoModelSculptReport, changed: readonly string[] | undefined): string[] {
    const drift = this.driftOf(run, work, report);
    if (!drift) return [];
    if (changed === undefined) return ['finish of a revision needs "changed": the parts you changed, added or removed for the request'];
    return driftFailures(drift, changed);
  }

  // --------------------------------------------------------------------------------------------------------- paid calls

  /**
   * The yield rule (spec §5.1): after three paid calls, 120 s or nine steps the claim gives the row back, uncounted. It is
   * due again only after one runner tick (and the runner never claims it twice in one run), so a younger row (a FAST run)
   * is claimed before it.
   */
  private async yieldIfDue(run: ClaimedRun, claim: C): Promise<PhotoModelRowOutcome | null> {
    const state = claim.agent!;
    if (this.host.stopped()) return this.host.shutdown(run);
    if (state.paidCalls < AGENT_YIELD_CALLS && Date.now() - state.startedAt < AGENT_YIELD_MS && state.hops <= AGENT_YIELD_HOPS) return null;
    return (await this.host.store.release(run, { afterMs: PHOTO_MODEL_TICK_MS, countAttempt: false, code: 'YIELD' })) ? 'delayed' : 'lost';
  }

  /**
   * The budget look-ahead, before anything is read: a run at a ceiling waits, and the vendor sees a date. `call` (P0 merge
   * review B1): the converse call that follows, priced as its reserve is (`converseLookAhead`); the classifier's `generate`
   * passes none.
   */
  private async lookAhead(run: ClaimedRun, feature: AiCaptureFeature, maxTokens: number, call?: ConverseLookAhead, instead?: (code: string) => Promise<AgentStepResult>): Promise<AgentStepResult | null> {
    let crossed: CaptureCeilingsCrossed;
    try {
      crossed = await this.host.ai.captureCeilings(feature, run.vendorId!, maxTokens, call);
    } catch (error) {
      const code = error instanceof AiError ? error.code : 'INTERNAL';
      return (await this.host.store.release(run, { afterMs: 15 * 60_000, countAttempt: false, code })) ? 'delayed' : 'lost';
    }
    const waiting = budgetCodeOf(crossed);
    // OC-33 (`sc-5g`): what the caller does in place of waiting.
    if (waiting && instead) return instead(waiting);
    return waiting ? ((await this.host.store.waitForBudget(run, waiting)) ? 'waiting-budget' : 'lost') : null;
  }

  /**
   * OC-27 D1: the look-ahead of a call at `tier`, and the row to make it at. A long-call row (`AGENT_COMPLEX_LONG_CALL`) is
   * priced at its own worst case first; when that would cross a monthly ceiling (or cannot be read), the call is made at
   * today's limits (`shortCallOf`) under today's look-ahead, so D1 never makes a run wait where it would have called before.
   * Any other row: the plain look-ahead, as before.
   */
  private async fitCall(run: ClaimedRun, feature: AiCaptureFeature, tier: AgentTier, promptTokens: number = AI_CONVERSE_LIMITS.maxPromptTokens, instead?: (code: string) => Promise<AgentStepResult>): Promise<{ tier: AgentTier } | { outcome: AgentStepResult }> {
    const short = shortCallOf(tier);
    if (short) {
      const crossed = await this.host.ai.captureCeilings(feature, run.vendorId!, tier.maxTokens, converseLookAhead(tier, promptTokens)).catch(() => null);
      if (crossed && !budgetCodeOf(crossed)) return { tier };
      const waiting = await this.lookAhead(run, feature, short.maxTokens, converseLookAhead(short, promptTokens), instead);
      return waiting ? { outcome: waiting } : { tier: short };
    }
    const waiting = await this.lookAhead(run, feature, tier.maxTokens, converseLookAhead(tier, promptTokens), instead);
    return waiting ? { outcome: waiting } : { tier };
  }

  private async waitForBudget(run: ClaimedRun, feature: AiCaptureFeature, maxTokens: number, call?: ConverseLookAhead): Promise<PhotoModelRowOutcome> {
    const crossed = await this.host.ai.captureCeilings(feature, run.vendorId!, maxTokens, call).catch(() => null);
    return (await this.host.store.waitForBudget(run, (crossed && budgetCodeOf(crossed)) ?? 'AI_BUDGET_EXCEEDED')) ? 'waiting-budget' : 'lost';
  }

  /**
   * Spec §5.4's order, immediately before a call: the set and the consent, then `noteAgentCall` (the round's budget from the
   * ledger, the product's cap, the count). `stop`: the round may send no more calls (a budget or its call cap); the caller
   * finishes with what the round has. Only a call the client never sent because the ledger could not be checked
   * (`AiNotSentError`) gives its count back (`notSent`); every other refusal before the send stays counted.
   */
  private async note(run: ClaimedRun, claim: C, work: DetailedWork, tier: AgentTier): Promise<{ run: ClaimedRun } | { stop: 'ROUND_BUDGET' | 'PRODUCT_CAPPED' | 'CALL_CAP' } | { outcome: PhotoModelRowOutcome }> {
    if (this.host.stopped()) return { outcome: await this.host.shutdown(run) };
    const ended = await this.host.setStillHolds(run, claim);
    if (ended) return { outcome: ended };
    // Part A5: a revision's sentence is in every call of the round; its author withdrawn, the round ends and nothing is sent (as FAST's own author).
    if (work.revision && !(await this.host.authorConsentHolds(work.revision.authorId))) return { outcome: await this.host.fail(run, 'CONSENT_WITHDRAWN') };
    if (!mayAgentCall(run.roundCalls, tier.callCap)) return { stop: 'CALL_CAP' };
    const noted = await this.host.store.noteAgentCall(run, { cap: tier.callCap, roundBudgetMicroUsd: tier.budgetMicroUsd, roundStartedAt: new Date(work.roundStartedAt), caps: this.host.caps() });
    if (noted.kind === 'ROUND_BUDGET' || noted.kind === 'PRODUCT_CAPPED') return { stop: noted.kind };
    if (noted.kind === 'REFUSED') return { outcome: 'lost' };
    const current: ClaimedRun = { ...run, roundCalls: noted.calls };
    // The process began to stop between the note and the send: nothing is sent. The count stays (only `notSent` gives one back).
    if (this.host.signal.aborted) return { outcome: await this.host.shutdown(current) };
    return { run: current };
  }

  private converse(
    run: ClaimedRun, feature: AiConverseFeature, tier: AgentTier, systemPrefix: string, tools: AiToolDefinition[], messages: AiConverseMessage[], maxPromptTokens?: number, toolChoice?: 'none', dropBoundThinking?: true,
    imageLimits: AgentImageLimits = USUAL_IMAGE_LIMITS,
  ): Promise<AiConverseResult> {
    return this.host.ai.converse({
      feature, vendorId: run.vendorId!, leaseScope: 'build', operationId: run.operationId, systemPrefix, tools, messages,
      effort: tier.effort, maxTokens: tier.maxTokens, timeoutMs: tier.timeoutMs, signal: this.host.signal, model: tier.model,
      // OC-29 A1: only an `sc-4c` agent call names its own limit; every other request is as before.
      ...(maxPromptTokens === undefined ? {} : { maxPromptTokens }),
      // OC-36: only an `sc-5g` round has limits of its own.
      ...(imageLimits === USUAL_IMAGE_LIMITS ? {} : { maxImages: imageLimits.maxImages, maxImageDataChars: imageLimits.maxChars }),
      // OC-29 F (lean): only a reviewer's last call says `none`.
      ...(toolChoice === undefined ? {} : { toolChoice }),
      // OC-31: only in a round whose conversation is known to have changed under its thinking.
      ...(dropBoundThinking === undefined ? {} : { dropBoundThinking }),
    });
  }

  /**
   * OC-31: the provider's prefix check refused the conversation (`AiPrefixMismatchError`; nothing was billed): an image re-made to
   * other bytes, a file that is gone, or a deploy that changed the system prompt in the middle of a round. The count is given
   * back, the round records `dropThinking`, and the same step makes the call again with it. Once a round: with the flag set, a
   * further refusal is any refused request's. Logged as an error, because an append-only conversation never gets here.
   */
  private async dropThinking(run: ClaimedRun, work: DetailedWork, role: CallEntry['role']): Promise<AgentStepResult> {
    this.host.log.error(`Photo model: run ${run.id} round ${run.round.id}: the ${role}'s conversation changed under its thinking (prefix check); the round goes on without the thinking it invalidated.`);
    const givenBack = await this.host.store.unnoteAgentCall(run, run.roundCalls);
    const current: ClaimedRun = givenBack ? { ...run, roundCalls: Math.max(0, run.roundCalls - 1) } : run;
    const next: DetailedWork = { ...work, dropThinking: true };
    if (!(await this.host.store.saveWork(current, { ...next }, { expect: guardOf(work) }))) return 'lost';
    return { next: { ...current, work: { ...next } } };
  }

  /** Spec §5.4's table for a failed call of the agent (`detailedAiFailureEffect`). */
  private async afterFailedAgentCall(run: ClaimedRun, work: DetailedWork, tier: AgentTier, transcript: Transcript, error: unknown): Promise<AgentStepResult> {
    if (!(error instanceof AiError)) {
      this.host.log.error(`Photo model: a call of run ${run.id} failed outside the client: ${(error as Error)?.name ?? 'error'}`);
      return this.host.retryOrFail(run, 'INTERNAL');
    }
    this.logRefusal(run, 'agent', error);
    if (error instanceof AiNotSentError) return this.notSent(run, error);
    // An abort this process caused by stopping never fails a round; the client booked the call at its worst case.
    if (this.host.stopped() && error.code === 'AI_ABORTED') return (await this.host.store.release(run, { afterMs: 1000, countAttempt: false, code: error.code })) ? 'delayed' : 'lost';
    // OC-30 step 0 (`sc-4f`, S0.2.1): a call the model never answered is not counted.
    if (sc4f(run) && notAnsweredByModel(error.code)) return this.notAnswered(run, work, error);
    const effect = detailedAiFailureEffect(error.code, { cutOffs: work.cutOffs, transients: work.transients, ...(controlled(run) ? { maxCutOffs: PHOTO_MODEL_DETAILED_MAX_CUT_OFFS_SC5G } : {}), ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) });
    switch (effect.kind) {
      case 'WAIT_BUDGET': {
        // OC-27 D1: priced at today's call (`shortCallOf`), so a refused 20k call never waits a month where a 16k call fits
        // (the next call's own look-ahead, `fitCall`, then makes it at 16k).
        const waitTier = shortCallOf(tier) ?? tier;
        const instead = this.finishInstead(run, work);
        if (instead) return instead(error.code);
        return this.waitForBudget(run, 'capture-build', waitTier.maxTokens, converseLookAhead(waitTier, agentLookAhead(run, work)));
      }
      case 'RELEASE': {
        let current = run;
        if (effect.transient) {
          const next: DetailedWork = { ...work, transients: work.transients + 1 };
          if (!(await this.host.store.saveWork(run, { ...next }, { expect: guardOf(work) }))) return 'lost';
          current = { ...run, work: { ...next } };
        }
        return (await this.host.store.release(current, { afterMs: effect.afterMs, countAttempt: effect.countAttempt, code: error.code })) ? 'delayed' : 'lost';
      }
      case 'CUT_OFF': {
        // Not appended: the agent is told, in the last user message, and the next call follows.
        this.host.log.log(`Photo model: run ${run.id} round ${run.round.id}: an answer of the agent was cut off or misshaped (${error.code}, ${work.cutOffs + 1} in this round's count, max ${tier.maxTokens} tokens, effort ${tier.effort}).`);
        const noted = withUserNote(transcript, !controlled(run) ? TEXT.cutOff : work.cutOffs === 0 ? SC5G_TEXT.cutOff : SC5G_TEXT.cutOffAgain);
        const written = await this.writeTranscript(run, null, noted, TRANSCRIPT_WORDS.cutOff, null);
        if ('outcome' in written) return written.outcome;
        const next: DetailedWork = { ...work, cutOffs: work.cutOffs + 1, seq: noted.seq, transcriptSha: written.sha256, after: written.after };
        if (!(await this.host.store.saveWork(run, { ...next }, { freshAttempts: true, expect: guardOf(work) }))) return 'lost';
        return { next: { ...run, attempts: 0, work: { ...next } } };
      }
      case 'FINISH_OR_FAIL':
        return this.finishOrFail(run, work, error.code, effect.code);
      case 'FAIL_ROUND':
        return this.host.fail(run, effect.code, effect.pauseEnrolmentMs);
    }
  }

  /**
   * P0 merge review B2: a call the client never sent (`AiNotSentError`: its budget check in the shared ledger could not be
   * made) gives back the count `note` wrote for it, and the row is released for 15 minutes, uncounted, as the look-ahead does
   * when the ledger is down. No transient is spent: nothing was sent or billed, so a ledger outage never fails a round.
   */
  private async notSent(run: ClaimedRun, error: AiNotSentError): Promise<PhotoModelRowOutcome> {
    this.host.log.warn(`Photo model: a call of run ${run.id} was not sent (the budget ledger could not be checked); its count is given back.`);
    await this.host.store.unnoteAgentCall(run, run.roundCalls);
    return (await this.host.store.release(run, { afterMs: PHOTO_MODEL_TRANSIENT_RETRY_MS, countAttempt: false, code: error.code })) ? 'delayed' : 'lost';
  }

  /**
   * OC-30 step 0 (`sc-4f`, S0.2.1): a call refused before the model answered (`AI_BUSY`: another call of the vendor holds its
   * lease; `AI_RATE_LIMITED`: the provider's 429, never billed) gives back the count `note` wrote, and the row is tried again
   * after `PHOTO_MODEL_BUSY_RETRY_MS_SC4F` (or the provider's retry-after), uncounted. One line, the code only.
   */
  private async notAnswered(run: ClaimedRun, work: DetailedWork, error: AiError, atBound?: () => Promise<AgentStepResult>): Promise<AgentStepResult> {
    const givenBack = await this.host.store.unnoteAgentCall(run, run.roundCalls);
    const n = (work.notAnswered ?? 0) + 1;
    this.host.log.log(`Photo model: run ${run.id} round ${run.round.id}: a call was refused ${error.code} before the model answered (${n} this round); ${givenBack ? 'its count is given back' : 'its count stays'}.`);
    const current: ClaimedRun = givenBack ? { ...run, roundCalls: Math.max(0, run.roundCalls - 1) } : run;
    // Architect review: a given-back count must not let a lasting refusal spin for ever.
    // The classifier falls back to its default tier, as for its other failures (code review).
    if (n > AGENT_NOT_ANSWERED_MAX) return atBound ? atBound() : this.finishOrFail(current, work, error.code, error.code);
    const next: DetailedWork = { ...work, notAnswered: n };
    if (!(await this.host.store.saveWork(current, { ...next }, { expect: guardOf(work) }))) return 'lost';
    // 15, 30, then 60 s (or the provider's retry-after when longer).
    const afterMs = Math.max(PHOTO_MODEL_BUSY_RETRY_MS_SC4F * 2 ** Math.min(n - 1, 2), (error.retryAfterSeconds ?? 0) * 1000);
    return (await this.host.store.release({ ...current, work: { ...next } }, { afterMs, countAttempt: false, code: error.code })) ? 'delayed' : 'lost';
  }

  /** OC-21b: a request the client refused before sending it is logged with the reason (a field path and a code, no content). */
  private logRefusal(run: ClaimedRun, role: CallEntry['role'], error: AiError): void {
    if (error instanceof AiRequestInvalidError) this.host.log.error(`Photo model: the client refused the ${role} request of run ${run.id} before sending it: ${error.reason}.`);
  }

  private callEntry(role: CallEntry['role'], tier: AgentTier, result: AiConverseResult, tools: string[]): CallEntry {
    return {
      role, model: result.model, effort: tier.effort, in: result.usage.inputTokens, out: result.usage.outputTokens, cacheRead: result.usage.cacheReadTokens,
      cacheWrite: result.usage.cacheWriteTokens, ms: result.durationMs, tools: tools.filter((name) => (AGENT_TOOL_NAMES as readonly string[]).includes(name)).slice(0, 16),
    };
  }

  /** Spec §11: one line per call, numbers and codes only. */
  private logCall(run: ClaimedRun, entry: CallEntry, seq: number): void {
    this.host.log.log(`Photo model: run ${run.id} round ${run.round.id} ${entry.role} seq ${seq} ${entry.model} ${entry.effort}: in ${entry.in}, out ${entry.out}, cache read ${entry.cacheRead}, `
      + `cache write ${entry.cacheWrite}, ${entry.ms} ms, tools [${entry.tools.join(',')}], round calls ${run.roundCalls}.`);
  }

  // ------------------------------------------------------------------------------------------------------------ helpers

  /**
   * The texture fixes (§17) and OC-18 C1/C9: `finish`'s swatches checked before the round ends. First the frame: a
   * material whose regions all look read off an overview's own pixels (`overviewFrameSuspect`) is named, with the factor.
   * Then the guards: the swatches run through the builder thread's finish on the build's own GLB (the GLB it makes is
   * dropped), and a material whose candidates are all refused is named, in words only (no measured number: the transcript
   * is stored). Each material is named at most `SWATCH_MAX_REFUSALS` times in a round (`swatchWarned`); after that its
   * swatches go to FINISH, which leaves the flat colour. A finish thread that fails names nothing: FINISH decides then.
   * OC-21c (`sc-3`): before the guards, the size rule (a candidate region under its photo's minimum), and after them a
   * texture under its minimum edge; both named as a guard's refusal, within the same two, with the close-up photos.
   * OC-27 decision (review of step 1, `f2`): a guarded material whose colour regions the guard run's measurement refused
   * (or whose regions disagree, `REGION_SPREAD`) is told once (`regionText`, `region:<material>`), within its two, unless the
   * finish call already told it (`told`); the frame line rides along with a refused region (§4.2a correction 5).
   */
  private async swatchRefusals(
    run: ClaimedRun, claim: C, work: DetailedWork, glb: Uint8Array, swatches: readonly FinishSwatch[], report: PhotoModelSculptReport, colourRegions: readonly FinishColourRegion[] = [],
    told: readonly string[] = [],
  ): Promise<{ text: string[]; keys: string[]; sized?: boolean; regionText?: string[]; notes?: string[] } | { outcome: PhotoModelRowOutcome }> {
    const warned = work.swatchWarned ?? [];
    const sizes = this.photoSizes(claim, work);
    const text: string[] = [];
    const keys: string[] = [];
    const all = [...new Set(swatches.map((swatch) => swatch.material))];
    const framed = new Set<string>();
    // The frame (OC-18 C1): once per material (`frame:<material>`), apart from the guards' two.
    for (const material of all) {
      if (warned.includes(`frame:${material}`)) continue;
      const own = swatches.filter((swatch) => swatch.material === material);
      const suspects = own.map((swatch) => (sizes[swatch.photo] ? overviewFrameSuspect(swatch, sizes[swatch.photo]!, work.photoPlan.edge) : null));
      if (suspects.every((suspect) => suspect !== null)) {
        const first = own[0]!;
        text.push(`swatch of ${material}: ${overviewFrameText(first, sizes[first.photo]!, suspects[0]!)}`);
        keys.push(`frame:${material}`);
        framed.add(material);
      }
    }
    const underBound = (material: string): boolean => !framed.has(material) && warned.filter((key) => key === material).length < SWATCH_MAX_REFUSALS;
    // OC-21c (`sc-3`, first rounds): the size rule, counted with the guards' refusals (`<material>`, the same two): a material
    // with a candidate region under its photo's minimum is named (the first such region), with the round's close-up photos.
    // A revision's swatches are the base's unless the request changed them: only its `held` materials are held to it (the
    // sentence asks about their texture, or the base's swatch was too small). FINISH records lowResolution in every sc-3 round.
    // OC-30 step 2: with material selection only prints come here; their box is judged by the materials gate, their content here.
    const prints = materialSelection(run, work);
    const strict = sc3(run) && !prints;
    const holds = (material: string): boolean => strict && (!work.revision || (work.revision.held ?? []).includes(material));
    let sized = false;
    const closeUps = strict ? closeUpPhotos(this.photoSlots(claim, work)) : [];
    if (strict) {
      for (const material of all.filter((name) => underBound(name) && holds(name))) {
        const small = smallSwatchRegions(swatches.filter((swatch) => swatch.material === material), sizes)[0];
        if (!small) continue;
        text.push(GATE_TEXT.swatchSmall(material, small, swatchMinimums(sizes[small.photo])!, closeUps));
        keys.push(material);
        sized = true;
      }
    }
    // The guards, in the same answer, for every other material still under its two refusals (`<material>`).
    const guarded = all.filter((material) => underBound(material) && !keys.includes(material));
    if (guarded.length === 0) return { text, keys, sized };
    // OC-27 B1 (`f2`, §4.2a correction 1): the guards here take the same reference as FINISH's (pins, this round's revised
    // colours, the colour regions), so the two never judge a swatch differently. `f1`: as it always was, without them.
    const f2 = finishFromF2(work.finishVersion);
    const references = f2 ? this.finishReferences(run, work, report) : { pins: [], metals: [], revised: [] };
    const tried = await this.finishGlb(run, claim, glb, swatches.filter((swatch) => guarded.includes(swatch.material)), references.pins, strict ? sizes : null, references.metals, work.finishVersion ?? 'f1',
      f2 ? { revised: references.revised, colourRegions: colourRegions.filter((region) => guarded.includes(region.material)), closeUps: closeUpPhotos(this.photoSlots(claim, work)) } : {});
    if ('outcome' in tried) return tried;
    for (const report of tried.report.swatches) {
      if (!guarded.includes(report.material) || keys.includes(report.material)) continue;
      // OC-21c: a texture under its photo's minimum edge is refused like a guard's refusal.
      if (holds(report.material) && report.code === 'APPLIED' && report.lowResolution) {
        text.push(GATE_TEXT.swatchCoarse(report.material, closeUps));
        keys.push(report.material);
        sized = true;
        continue;
      }
      const lightness = swatchLightnessRefusal(report);
      const why = report.code === 'SWATCH_COLOUR'
        ? (lightness ? `the patch is much ${lightness} than the material's colour in this build` : 'the patch is a different colour from the material in this build')
        : report.code === 'SWATCH_GLARE' ? 'the patch shows reflections or glare, and no clean part of it was found'
          : report.code === 'SWATCH_UNREADABLE' ? 'the patch could not be read'
            // OC-27 §5.0i (`f3`): the content guard; no clean window of it was found either.
            : report.code === 'SWATCH_MIXED' ? 'the patch holds more than the material (background, a label, another part or a deep shadow), and no clean part of it was found: draw it only on the material' : null;
      if (!why) continue;
      text.push(`swatch of ${report.material}: ${why}`);
      keys.push(report.material);
    }
    if (!f2) return { text, keys, sized };
    // OC-27 §5.0f (`sc-4c`): a texture repeat raised to its material's least is said with any refusal of this call (an accepted
    // finish has no answer to say it in; the finish text states the rule, and the report records it).
    const notes = sc4c(run) ? tried.report.swatches.filter((report) => guarded.includes(report.material) && report.code === 'APPLIED' && report.repeatRaised)
      .map((report) => SC4C_TEXT.swatchRepeat(report.material, Math.min(...report.repeatRaised!.askedMm), report.repeatRaised!.minMm)) : [];
    const regionText: string[] = [];
    for (const { material, measured } of tried.report.swatches) {
      if (!measured || !guarded.includes(material) || told.includes(regionKey(material)) || keys.includes(regionKey(material)) || !regionMayRefuse(warned, material)) continue;
      const lines = [
        ...measured.regions.filter((row) => row.code !== 'MEASURED').map((row) => colourRegionLine(material, row, colourRegionReason(row.code as ColourRegionRefusal | 'REGION_EXTRA', row.photo, sizes[row.photo]), sizes, work.photoPlan.edge)),
        ...(measured.code === 'REGION_SPREAD' ? [`colour regions of ${material}: they disagree in colour (one may be in shadow or on another material)`] : []),
      ];
      if (lines.length === 0) continue;
      regionText.push(...lines);
      keys.push(regionKey(material), ...(keys.includes(material) ? [] : [material]));
    }
    return { text, keys, sized, regionText, ...(notes.length > 0 ? { notes } : {}) };
  }

  /**
   * Part A4: the chosen build's GLB through `host.finishGlb`. The swatches' photos are the stored set photos the plan names
   * (as `zoom` reads them), read after the set and the consent are held once more. A finish that fails or times out keeps
   * the build's own GLB (the version is still the passing build), with the reason in the report; a shutdown ends the step.
   */
  private async finishGlb(
    run: ClaimedRun, claim: C, glb: Uint8Array, swatches: readonly FinishSwatch[], pins: readonly ColourPin[] = [], minEdgeSizes: readonly PhotoSize[] | null = null, metals: readonly string[] = [],
    finish: FinishVersion = 'f1', references: { revised?: readonly string[]; colourRegions?: readonly FinishColourRegion[]; closeUps?: readonly number[]; library?: AgentFinishLibraryInput[]; libraryVersion?: string } = {},
  ): Promise<{ glb: Uint8Array; report: AgentFinishReport } | { outcome: PhotoModelRowOutcome }> {
    let frames: Buffer[] = [];
    const revised = references.revised ?? [];
    const regions = swatches.length > 0 ? references.colourRegions ?? [] : [];
    const closeUps = references.closeUps ?? [];
    if (swatches.length > 0) {
      if (this.host.stopped()) return { outcome: await this.host.shutdown(run) };
      const ended = await this.host.setStillHolds(run, claim);
      if (ended) return { outcome: ended };
      const read = await this.framesOf(run, claim);
      if (!Array.isArray(read)) return { outcome: read };
      frames = read;
    }
    const input: AgentFinishInput = {
      glb, maxBytes: PHOTO_MODEL_GLB_MAX_BYTES,
      swatches: swatches.map((swatch) => ({
        material: swatch.material, photo: frames[swatch.photo] ?? null, widthMm: swatch.widthMm,
        region: { x0: swatch.x0, y0: swatch.y0, x1: swatch.x1, y1: swatch.y1 },
        // OC-21c (`sc-3` only, `minEdgeSizes`): the texture's least edge by the swatch's photo (`swatchMinimums`).
        ...(minEdgeSizes && swatchMinimums(minEdgeSizes[swatch.photo]) ? { minEdge: swatchMinimums(minEdgeSizes[swatch.photo])!.edge } : {}),
      })),
      ...(pins.length > 0 ? { pins: pins.map((pin) => ({ ...pin, linear: [...pin.linear] as [number, number, number] })) } : {}),
      ...(metals.length > 0 ? { metals: [...metals] } : {}),
      // OC-27 step 1: only an f2 round names its version (an f1 input is exactly what it was).
      ...(finishFromF2(finish) ? { finish } : {}),
      // OC-27 B1 (`f2` only, §4.2a): the revised materials and the colour regions, each region with its stored photo and
      // whether that photo is a close-up (the CLOSEUP slot: never a colour region).
      ...(finishFromF2(finish) && revised.length > 0 ? { revised: [...revised] } : {}),
      // OC-30 step 2: the picked library materials with their maps; each carries its own colour, so no photo is read for them.
      ...(references.library ? { library: references.library, libraryVersion: references.libraryVersion } : {}),
      ...(finishFromF2(finish) && regions.length > 0 ? {
        colourRegions: regions.map((region) => ({
          material: region.material, photo: frames[region.photo] ?? null, index: region.photo, region: { x0: region.x0, y0: region.y0, x1: region.x1, y1: region.y1 },
          ...(closeUps.includes(region.photo) ? { closeUp: true } : {}),
        })),
      } : {}),
    };
    try {
      return await this.host.finishGlb(input);
    } catch (error) {
      const raw = (error as { code?: unknown } | null)?.code;
      if (raw === 'ABORTED' || this.host.stopped()) return { outcome: await this.host.shutdown(run) };
      const code = finishErrorOf(raw);
      // OC-36: a pattern cut from a photo never costs the materials: once more with the library rows' own look.
      if (input.library?.some((entry) => entry.pattern)) {
        this.host.log.warn(`Photo model: the finish of run ${run.id} failed with photo patterns (${code}); finished without them.`);
        const bare = input.library.map(({ pattern: _pattern, ...entry }) => entry);
        const { glb: plain, report } = await this.host.finishGlb({ ...input, library: bare }).catch((again: unknown) => {
          if ((again as { code?: unknown } | null)?.code !== 'ABORTED') this.host.log.warn(`Photo model: the finish of run ${run.id} failed without them too (${finishErrorOf((again as { code?: unknown } | null)?.code)}).`);
          return { glb: null, report: null };
        });
        if (plain && report) return { glb: plain, report: { ...report, patternsDropped: true } };
        if (this.host.stopped()) return { outcome: await this.host.shutdown(run) };
      }
      this.host.log.warn(`Photo model: the finish of run ${run.id} failed (${code}); its version keeps the build's own GLB.`);
      // OC-27: an f2 round's report says f2 even when its finish failed, so a revision of this version keeps f2.
      return { glb, report: { clearcoat: [], swatches: [], textureEdge: null, changed: false, error: code, ...(laterFinishOf(finish) ? { version: laterFinishOf(finish)! } : {}) } };
    }
  }

  /** OC-30 step 2: the release a round picks from, or null when it has no row to pick (told at PREPARE, before any paid call: the round is then as `sc-4f`). */
  private async libraryRelease(run: ClaimedRun, base: string | null | undefined): Promise<string | null> {
    const library = this.host.library;
    // A revision's base says its release; a base without one has no library materials to keep.
    if (!library || base === null) return null;
    if (base !== undefined) return base;
    const version = library.version();
    try {
      if ((await library.pool(version)).length > 0) return version;
      this.host.log.warn(`Photo model: run ${run.id}: the material library ${version} has no reviewed, pickable row; the round runs without it.`);
    } catch (error) {
      this.host.log.warn(`Photo model: run ${run.id}: the material library ${version} could not be read (${(error as Error)?.name ?? 'error'}); the round runs without it.`);
    }
    return null;
  }

  /**
   * OC-30 step 2: the library pick of a build's materials, in the finish's thread. A revision keeps its base's picks (repainted
   * where the build's colour changed, `repainted`), but for a material whose texture the request is about, and what its agent said. A material with a print's swatch is left to the swatch. `picks`
   * null: the library or the thread failed (logged); the caller goes on without.
   */
  private async pickLibrary(
    run: ClaimedRun, claim: C, work: DetailedWork, glb: Uint8Array, report: PhotoModelSculptReport, said: MaterialInput, swatches: readonly FinishSwatch[],
  ): Promise<{ picks: MaterialPick[] | null; off?: PerceptionOff } | { outcome: PhotoModelRowOutcome }> {
    const library = this.host.library;
    if (!library || work.library === undefined) return { picks: null };
    let frames: Buffer[] = [];
    if (said.regions.length > 0) {
      if (this.host.stopped()) return { outcome: await this.host.shutdown(run) };
      const ended = await this.host.setStillHolds(run, claim);
      if (ended) return { outcome: ended };
      const read = await this.framesOf(run, claim);
      if (!Array.isArray(read)) return { outcome: read };
      frames = read;
    }
    const slots = this.photoSlots(claim, work);
    const closeUps = closeUpPhotos(slots);
    const fronts = new Set(slots.flatMap((slot, index) => (slot === 'FRONT' ? [index] : [])));
    const { pins, metals, revised } = this.finishReferences(run, work, report);
    const base = work.revision?.picks ?? [];
    const answers = { ...Object.fromEntries(base.flatMap((pick) => (pick.answer ? [[pick.material, pick.answer]] : []))), ...said.answers };
    // OC-30 step 6 (`sc-5f`): the masks of the photos the regions are on.
    const held = await this.regionMasks(run, claim, work, said.regions);
    if ('outcome' in held) return held;
    const off = held.off ? { off: held.off } : {};
    try {
      const input: MaterialPickInput = {
        glb, rows: await library.pool(work.library), answers, pins: pins.map((pin) => ({ material: pin.material, parts: [...pin.parts] })), chosen: [...new Set([...metals, ...revised])], ...(controlled(run) ? { boards: true, ...(run.materialHint ? { said: saidColours(run.materialHint) } : {}), ...(work.gates?.table ? { mmPerPx: photoScales(work.gates.table), uneven: unevenScales(work.gates.table) } : {}) } : {}),
        kept: base.filter((pick) => !(work.revision?.held ?? []).includes(pick.material)),
        regions: said.regions.map((region) => ({
          material: region.material, photo: frames[region.photo] ?? null, index: region.photo, region: { x0: region.x0, y0: region.y0, x1: region.x1, y1: region.y1 },
          ...(closeUps.includes(region.photo) ? { closeUp: true } : {}), ...(fronts.has(region.photo) ? { front: true } : {}), ...(region.part ? { part: region.part } : {}),
        })),
      };
      // A pick that fails is made once more with less: without the masks, then (OC-36) without the photo regions, from what the
      // agent said and the build declares. A wrong box never costs the materials.
      const again = (what: string, next: () => Promise<MaterialPickOutput>) => (error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === 'ABORTED' || this.host.stopped()) throw error;
        this.host.log.warn(`Photo model: run ${run.id}: the material pick with ${what} failed (${(error as Error)?.name ?? 'error'}); picked without them.`);
        return next();
      };
      const plain = () => (input.regions.length === 0 ? library.pick(input) : library.pick(input).catch(again('photo regions', () => library.pick({ ...input, regions: [] }))));
      const { picks } = held.masks.length === 0 ? await plain() : await library.pick({ ...input, masks: held.masks, believed: work.perception?.told ?? [] }).catch(again('masks', plain));
      return { picks: picks.filter((pick) => !swatches.some((swatch) => swatch.material === pick.material)), ...off };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ABORTED' || this.host.stopped()) return { outcome: await this.host.shutdown(run) };
      this.host.log.warn(`Photo model: the material pick of run ${run.id} failed (${(error as Error)?.name ?? 'error'}).`);
      return { picks: null, ...off };
    }
  }

  /** OC-30 step 2: FINISH's library entries: the stored picks (else picked now) with their rows and maps; `unreadable`: those left out. */
  private async libraryOfFinish(
    run: ClaimedRun, claim: C, work: DetailedWork, glb: Uint8Array, report: PhotoModelSculptReport, chosen: FinishState,
  ): Promise<{ entries: AgentFinishLibraryInput[]; picks: MaterialPick[]; unreadable: string[]; off?: PerceptionOff } | { outcome: PhotoModelRowOutcome }> {
    let picks = chosen.picks ?? null;
    let off: PerceptionOff | undefined;
    if (!picks) {
      const said = { regions: chosen.colourRegions ?? work.materialInput?.regions ?? [], answers: work.materialInput?.answers ?? {} };
      const picked = await this.pickLibrary(run, claim, work, glb, report, said, chosen.swatches);
      if ('outcome' in picked) return picked;
      off = picked.off;
      // The library could not be read: a revision still keeps its base's materials.
      picks = picked.picks ?? work.revision?.picks ?? [];
    }
    // OC-35: a pattern is made again from its photo.
    let photos: Buffer[] = [];
    if (picks.some((pick) => pick.slug && pick.pattern && !('even' in pick.pattern))) {
      if (this.host.stopped()) return { outcome: await this.host.shutdown(run) };
      const ended = await this.host.setStillHolds(run, claim);
      if (ended) return { outcome: ended };
      const read = await this.framesOf(run, claim);
      if (!Array.isArray(read)) return { outcome: read };
      photos = read;
    }
    const patternFor = (pick: MaterialPick): Pick<AgentFinishLibraryInput, 'pattern'> => {
      if (!pick.pattern) return {};
      const photo = 'even' in pick.pattern ? undefined : photos[pick.pattern.photo];
      return { pattern: { pick: pick.pattern, ...(photo ? { photo } : {}) } };
    };
    const entries: AgentFinishLibraryInput[] = [];
    const unreadable: string[] = [];
    for (const pick of picks) {
      if (!pick.slug || pick.revision === null) continue;
      let found: Pick<AgentFinishLibraryInput, 'row' | 'maps'> | null = null;
      for (let tries = 0; tries < 2 && !found; tries++) {
        try { found = await this.host.library!.material(pick.slug, pick.revision); } catch { found = null; }
      }
      if (found) entries.push({ material: pick.material, ...found, reference: { ...pick.reference }, ...(pick.grain ? { grain: directionOf(pick.grain) } : {}), ...patternFor(pick) });
      else unreadable.push(pick.material);
    }
    if (unreadable.length > 0) this.host.log.warn(`Photo model: run ${run.id}: ${unreadable.length} library material(s) could not be read; they keep the build's own look.`);
    return { entries, picks, unreadable, ...(off ? { off } : {}) };
  }

  private async framesOf(run: ClaimedRun, claim: C): Promise<Buffer[] | PhotoModelRowOutcome> {
    if (claim.agent?.frames) return claim.agent.frames;
    const frames = await this.host.frames(run, claim);
    if (Array.isArray(frames) && claim.agent) claim.agent.frames = frames;
    return frames;
  }

  /** OC-21c: the slots of the round's photos (as `photoSizes`), by the set's own record; null where a photo has none. */
  private photoSlots(claim: C, work: DetailedWork): (string | null)[] {
    return work.photoPlan.photos.map((index) => claim.set.slots[index] ?? null);
  }

  /** The stored photos' sizes, by the set's own record, for the photos of the round's plan (all of them, in set order). */
  private photoSizes(claim: C, work: DetailedWork): PhotoSize[] {
    return work.photoPlan.photos.map((index) => ({ width: claim.set.frames[index]?.width ?? 0, height: claim.set.frames[index]?.height ?? 0 }));
  }

  /** Every reference of the conversation as bytes: overviews and zooms re-made from the stored photos, previews read from the build's own files. */
  private async resolve(run: ClaimedRun, claim: C, work: DetailedWork, messages: readonly StoredMessage[]): Promise<Awaited<ReturnType<typeof resolveMessages>> | { outcome: PhotoModelRowOutcome }> {
    const frames = await this.framesOf(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    const sizes = this.photoSizes(claim, work);
    const cache = claim.agent!.images;
    class Unavailable extends Error {}
    try {
      return await resolveMessages(messages, async (ref) => {
        const key = JSON.stringify(ref);
        const known = cache.get(key);
        if (known) return known;
        let image: ResolvedImage;
        if (ref.kind === 'photo') {
          const stored = frames[ref.i];
          if (!stored) return null;
          const overview = await overviewPhoto(stored, claim.set.frames[ref.i], work.photoPlan.edge, sc2(run));
          // Spec §17 item 22, OC-31: a sha that differs is a cache miss, and a prefix the provider refuses once (`dropThinking`).
          if (work.photoPlan.shas[work.photoPlan.photos.indexOf(ref.i)] !== sha256Hex(overview)) this.host.log.warn(`Photo model: run ${run.id}: overview ${ref.i} was re-encoded to other bytes (a cache miss, and the prefix check will refuse the conversation).`);
          image = { mediaType: 'image/jpeg', data: overview.toString('base64') };
        } else if (ref.kind === 'zoom') {
          const stored = frames[ref.photo];
          const size = sizes[ref.photo];
          if (!stored || !size) return null;
          try {
            const zoom = await zoomImage(stored, size, ref);
            if (zoom.sha256 !== ref.sha) this.host.log.warn(`Photo model: run ${run.id}: a zoom of photo ${ref.photo} was re-cropped to other bytes (a cache miss, and the prefix check will refuse the conversation).`);
            image = { mediaType: 'image/jpeg', data: zoom.jpeg.toString('base64') };
          } catch {
            return null;
          }
        } else if (ref.kind === 'overlay') {
          // OC-27 D (§5.0h): re-drawn from the stored photo, the build's file and the camera the reference carries.
          const stored = frames[ref.photo];
          const size = sizes[ref.photo];
          if (!stored || !size || !(size.width > 0) || !(size.height > 0)) return null;
          const glb = await this.get(run, photoModelSculptOutputKey(run.id, run.round.id, { build: ref.build, wait: ref.wait, tries: ref.tries }, 'out.glb'));
          if (glb === 'UNAVAILABLE') throw new Unavailable();
          if (glb === 'MISSING') return null;
          // Code review: a fault while drawing is a line in its place (as a zoom's), never a failed run.
          try {
            const drawn = await renderOverlay(stored, glb, overlayCameraOf(ref.cam, size.width / size.height), { W: work.size.width * 1000, D: work.size.depth * 1000, H: work.size.height * 1000 }, size);
            if ('why' in drawn) return null;
            if (drawn.sha256 !== ref.sha) this.host.log.warn(`Photo model: run ${run.id}: the outline of build ${ref.build} was re-drawn to other bytes (a cache miss, and the prefix check will refuse the conversation).`);
            image = { mediaType: 'image/jpeg', data: drawn.jpeg.toString('base64') };
          } catch (error) {
            this.host.log.warn(`Photo model: run ${run.id}: the outline of build ${ref.build} could not be re-drawn (${error instanceof Error ? error.name : 'error'}).`);
            return null;
          }
        } else {
          // Part A5: a preview of the base version's build is an earlier round's file under this run.
          const file = await this.get(run, photoModelSculptOutputKey(run.id, ref.round ?? run.round.id, { build: ref.build, wait: ref.wait, tries: ref.tries }, photoModelPreviewFile(ref.view)));
          if (file === 'UNAVAILABLE') throw new Unavailable();
          if (file === 'MISSING' || file.length < 8 || file.toString('latin1', 1, 4) !== 'PNG') return null;
          image = { mediaType: 'image/png', data: file.toString('base64') };
        }
        cache.set(key, image);
        return image;
      });
    } catch (error) {
      if (error instanceof Unavailable) return { outcome: await this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE') };
      return { outcome: await this.host.retryOrFail(run, 'INPUTS_UNREADABLE') };
    }
  }

  /** The transcript the row names, read and held to its sha. A fault of storage is tried again; anything else is INTERRUPTED. */
  private async loadTranscript(run: ClaimedRun, seq: number, sha256: string, after: PhotoModelTranscriptAfter, check: number | null): Promise<Loaded> {
    const key = check === null ? photoModelTranscriptKey(run.id, run.round.id, seq, after) : photoModelCheckTranscriptKey(run.id, run.round.id, check, seq, after);
    const bytes = await this.get(run, key);
    if (bytes === 'UNAVAILABLE') return { outcome: await this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE') };
    const transcript = bytes === 'MISSING' ? null : decodeTranscript(bytes, { seq, sha256 });
    if (!transcript) return { outcome: await this.host.fail(run, 'INTERRUPTED') };
    return { transcript };
  }

  /**
   * One transcript object, write-once by its name: after a paid call the call's id, after tool results the first tool
   * use's id (or a fixed word) and this claim's nonce. It counts only once the row's compare-and-set takes its sha. The
   * object after a paid call holds the paid answer: its write is tried once more when it fails (the same bytes, same name).
   */
  private async writeTranscript(
    run: ClaimedRun, claim: C | null, transcript: Transcript, word: string | null, callId: string | null, check: number | null = null,
  ): Promise<{ sha256: string; after: PhotoModelTranscriptAfter } | { outcome: PhotoModelRowOutcome }> {
    if (transcript.seq > PHOTO_MODEL_TRANSCRIPT_MAX_SEQ) return { outcome: await this.host.fail(run, 'INTERNAL') };
    const after: PhotoModelTranscriptAfter = callId !== null && PHOTO_MODEL_RUN_ID.test(callId) ? { callId }
      : { toolUseId: word !== null && TOOL_USE_ID.test(word) ? word : 'call', writer: claim?.agent?.writer ?? randomUUID() };
    const { bytes, sha256 } = encodeTranscript(transcript);
    const key = check === null ? photoModelTranscriptKey(run.id, run.round.id, transcript.seq, after) : photoModelCheckTranscriptKey(run.id, run.round.id, check, transcript.seq, after);
    class NotStored extends Error {}
    const stored = 'callId' in after
      ? await this.twice(async () => {
        if (!(await this.put(run, key, bytes))) throw new NotStored();
        return true;
      }).catch((error: unknown) => {
        if (error instanceof NotStored) return false;
        throw error;
      })
      : await this.put(run, key, bytes);
    if (!stored) return { outcome: await this.host.retryOrFail(run, 'STORAGE_UNAVAILABLE') };
    return { sha256, after };
  }

  private async get(run: ClaimedRun, key: string): Promise<Buffer | 'MISSING' | 'UNAVAILABLE'> {
    try {
      return await this.host.storage.getPhotoModelAgentObject(key, { runId: run.id });
    } catch (error) {
      if (error instanceof ReviewObjectError && error.code === 'REVIEW_KEY_INVALID') throw error;
      return error instanceof ReviewObjectError && error.code === 'REVIEW_OBJECT_MISSING' ? 'MISSING' : 'UNAVAILABLE';
    }
  }

  private async put(run: ClaimedRun, key: string, bytes: Uint8Array): Promise<boolean> {
    try {
      await this.host.storage.putPhotoModelAgentObject(key, { runId: run.id }, bytes);
      return true;
    } catch (error) {
      if (error instanceof ReviewObjectError && error.code === 'REVIEW_KEY_INVALID') throw error;
      return false;
    }
  }

  private async advance(run: ClaimedRun, to: PhotoModelStep, work: DetailedWork, expect?: WorkGuard): Promise<AgentStepResult> {
    if (!(await this.twice(() => this.host.store.advance(run, to, { ...work }, expect)))) return 'lost';
    return { next: { ...run, step: to, attempts: 0, worker: { ...NO_WORKER }, work: { ...work } } };
  }

  /** A write that keeps a paid answer is tried once more when the statement itself fails (a dropped connection). */
  private async twice<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch {
      return write();
    }
  }
}

