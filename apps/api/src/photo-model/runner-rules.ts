/**
 * OC-10a part 7: the runner's decisions that need no database, no storage and no model: its gate, its start warnings, what a
 * repair answer carries, the questions a version opens, and what a stored scan measure says. `run-state.ts` holds the state
 * machine; this file holds what the runner adds around it.
 */
import type { CheckRow } from '@keyif/photo-model';
import { PHOTO_MODEL_CALL_LIMITS, PHOTO_MODEL_LEASE_TTL_MS } from './call-limits';
import { CHECK_QUESTION_CODES, QUESTIONS_PER_VERSION_MAX } from './correction';
import { modelQuestionsOf } from './prompts';
import { hasScoreKey, PHOTO_MODEL_CALL_WORST_MICRO_USD } from './run-state';
import { PHOTO_MODEL_ROW_LEASE_SECONDS } from './run-store';

/** The runner's timer, as the judge's; and how many runs one tick claims (a claim can hold a call of several minutes). */
export const PHOTO_MODEL_TICK_MS = 15_000;
export const PHOTO_MODEL_ROWS_PER_RUN = 3;
/** The purge sweep's own timer and batch. */
export const PHOTO_MODEL_PURGE_TICK_MS = 60_000;
export const PHOTO_MODEL_PURGE_BATCH = 20;
/** A run whose vendor is not approved or not on the list right now is looked at again after this long; the attempt is not counted. */
export const PHOTO_MODEL_HOLD_RETRY_MS = 15 * 60_000;
/** A build or a storage write that failed for a reason that may pass is tried again after this long, counted. */
export const PHOTO_MODEL_INPUT_RETRY_MS = 60_000;
/**
 * The prompt texts a run was started with (`prompts.ts`: `SYSTEM`, `blueprintTask` with its questions, `repairTask`). Raise
 * it with every change of a text a run's calls are made from. `pm-2` (part 9): the round task of later rounds (`roundTask`);
 * `SYSTEM`, `blueprintTask` and `repairTask` are unchanged. `pm-3` (review of part 9): the round task's escaped fences,
 * numbered counts, "Correction <n>" image labels and lineage wording. `pm-4` (part 8): the frame calls (`frameTask` in a first
 * round, unchanged; `productFrameTask` for a FRAME correction; `frameFixTask`) with `FRAME_SCHEMA` as structured output.
 */
export const PHOTO_MODEL_PROMPT_VERSION = 'pm-4';
/**
 * `pm-5` (part 8b, plan rule 35): the frame calls trace the bars in the photos (`photoFrameTask`, `photoFrameFixTask`,
 * `PHOTO_FRAME_SCHEMA`); every other text is `pm-4`'s. `pm-6` (part 8b after its first paid trial): each traced photo also
 * places the measured box's eight corners (`corners`), the cameras are pinhole cameras fitted to them, and the fix restates the
 * 0..1000 coordinates. `pm-7` (plan rule 36, after the second paid trial): no box corners; the answer names the frame's own
 * points (feet, joints, fixed points) and marks them per photo, the program solves the cameras and the points together
 * (`frame-landmarks.ts`), and the frame fix answers with what it changes only. `pm-8` (after the pm-7 trial, whose marks on
 * portrait photos used the width's units for y): each photo's pixel size and the per-axis rule in the task, and a photo the fix
 * lists replaces all its marks. Only a run started with `PHOTO_MODEL_FRAME_FROM_PHOTOS` on gets it; a run enrolled with an
 * earlier version makes no further frame call (its texts are gone), and an answer already stored still assembles.
 */
export const PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS = 'pm-8';
/** The prompt version a run is enrolled with: `pm-8` while the frame layer is measured against the photos, else `pm-4`. */
export const photoModelPromptVersion = (frameFromPhotos: boolean): string => (frameFromPhotos ? PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS : PHOTO_MODEL_PROMPT_VERSION);
/**
 * OC-17 (spec §4): the prompt version a DETAILED run is enrolled with: the script agent's system prompt (F0 v3's, with the
 * vendored forma spec text). FAST runs keep `photoModelPromptVersion`. OC-31: `sc-4f`, was `sc-3`: the 5.6 models refuse a
 * conversation that prunes (every version before `sc-4c`); `sc-4f` is what paid batch 1 ran (`sc-4e`) with that batch's fixes.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED: string = 'sc-4f';
/**
 * The DETAILED versions before it, whose runs keep their texts and behaviour: `sc-2` (the texture fixes and the coordinate
 * frame, OC-17 spec §17 items 93–100), `sc-1` (the first). `sc-3` is OC-20 (the mandatory process steps, `agent-gates.ts`).
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC2 = 'sc-2';
/**
 * OC-20's version as a literal: the loop gates its steps on this version or a later one (`promptVersionAtLeast`), never on
 * the moving current one.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3 = 'sc-3';
/**
 * OC-27 §4.2a correction 5: `sc-4a`, the first part of `sc-4`: `sc-3`'s texts with `finish`'s colour regions (its tool text
 * and schema, and the revision opening's finish input), built and verified before the rest of `sc-4`. Selectable by
 * `PHOTO_MODEL_DETAILED_PROMPT_VERSION` until OC-31; only runs already recorded with it still use it.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4A = 'sc-4a';
/**
 * OC-27 step 2 part 1 (spec §5.0, architect review): `sc-4b` is `sc-4a` with the construction texts (forma's loft and sweep
 * as they behave, the pieces and setback rules, rigid parts mounted on soft ones, no `measure` with a build in one turn, the
 * reviewer's clay and joint wording), the worker's `plan` mode (no same-material union, clay previews), checks on a part's
 * pieces as one and the plan-free embedding probe (the build-source stubs of a pruned conversation were taken out in the
 * review of step 2: they edited earlier assistant turns). Selectable by
 * `PHOTO_MODEL_DETAILED_PROMPT_VERSION`, not the default; production requires `f2` as for `sc-4a`.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B = 'sc-4b';
/**
 * OC-27 §5.0c (architect review of 5.0b/5.0c, items 1-5 and 7): `sc-4c` is `sc-4b` with each part's shape in `measure`
 * (axis, section, crown, edge radii; profiles with their part and height; a partial update form; the shape fields kept on
 * reload), "every flat part" reworded so soft parts are not called flat, and per-part form lines on every build for the parts
 * declared curved or soft (`agent-form.ts`: lines only, never a refusal). Selectable by `PHOTO_MODEL_DETAILED_PROMPT_VERSION`,
 * not the default; production requires `f2` as for `sc-4a`.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C = 'sc-4c';
/**
 * OC-27 Part 3 (spec §5.0g): `sc-4d` is `sc-4c` with the joints the agent declares in `measure` (`agent-joints.ts`), read on
 * every build of a first round as lines only (never a refusal: refusals wait for `sc-4f`, spec §5.0g and §5.0h), and the joints not met
 * passed to the reviewer and the admin build log. The worker is unchanged. Selectable, not the default; f2 in production.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D = 'sc-4d';
/**
 * OC-27 D (spec §5.0h, owner option 1): `sc-4e` is `sc-4d` with `measure`'s marks, the front photo's camera solved from them
 * (`agent-marks.ts`) and the build's outline drawn over the front photo (`agent-overlay.ts`) on the first build of a first
 * round and for the reviewer of the reviewed build. Side and diagonal cameras are never drawn. API only. Selectable, f2 in production.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4E = 'sc-4e';
/**
 * OC-27 §5.0i and OC-30 step 0 (paid batch 1): `sc-4f` is `sc-4e` with run control and cost hygiene: calls the model never
 * answered not counted, the reviewer's calls reserved at its start and its last call made to answer, escalation on a structural
 * difference only, the `trim` kind and one-line kind refusals, marks kept on a resend, the joint false-alarm fixes and the marks
 * gate behind its own switch (off). The swatch rules of §5.0i item 1(b)/(c) are not in it (sc-4h). API only. Selectable; f3 in
 * production (the plan's pairing). The joint refusals once planned as sc-4f are sc-4g.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4F = 'sc-4f';
/**
 * OC-30 step 2: `sc-4h` is `sc-4f` whose materials are library materials: code picks one per material from its name and its
 * colour regions (`material-pick.ts`), and `finish` asks for regions instead of swatches. Only with the finish `f4`.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4H = 'sc-4h';
/**
 * OC-30 step 4: `sc-5a` is `sc-4f` with the code-only checks V1 on every build of a first round (a part hidden inside another,
 * mirror twins that differ, what changed since the reviewed build) and the joints' footprint and hidden-end rules. Lines only.
 * API only; its tools, system prompt and reviewer texts are sc-4f's. f3 or f4 in production, as sc-4f. Its order (4.01) is above
 * every `sc-4<letter>`, so it has their ordered gates; `sc-4h`'s material selection is asked by name and is not its own.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5A = 'sc-5a';
/**
 * OC-30 step 5: `sc-5b` is `sc-5a` with the closed-question review in a first round: one call that answers a fixed catalogue from
 * the photos alone (`review-questions.ts`), compared in code with the build (`agent-readings.ts`). Lines only, never an
 * escalation. API only; the agent's tools and system prompt are sc-5a's. NOT RELEASED: its offline gate did not pass (OC-30 S5.8),
 * so production refuses it (`env.schema.ts`). Its order is 4.02.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5B = 'sc-5b';
/** The versions with the closed-question review, named one by one: `sc-5e` sorts above `sc-5b` and does not have it. */
export const PHOTO_MODEL_CLOSED_REVIEW_VERSIONS: readonly string[] = [PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5B];
/**
 * OC-30 integration: `sc-5e` is `sc-5a` with `sc-4h`'s material selection (`PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS`), and without
 * `sc-5b`'s closed-question review. Its tools and system prompt are sc-4h's, its build lines sc-5a's. Its V1 reads a
 * see-through material from its family name, Turkish too, because sc-4h's texts ask for such names. API only; the finish `f4`
 * on every stack. Its order is 4.05: above `sc-5c` and `sc-5d`, which the plan reserves for other steps, so what those bring must
 * be asked by name, never by order.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5E = 'sc-5e';
/**
 * OC-30 step 6: `sc-5f` is `sc-5e` with product masks (`perception.ts`): the classifier is also asked for the product's box, a
 * colour region that lies off the product's mask is asked about, and the first message carries product crops. Without the
 * service it has `sc-5e`'s conversation but for `finish`'s own text (step 6b, `PHOTO_MODEL_GRAIN_WORD_VERSIONS`). NOT RELEASED: no box of the classifier's has been measured, so production refuses it. The
 * plan's reserved `sc-5c` is not used: it would sort below `sc-5e`. Its order is 4.06.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5F = 'sc-5f';
/**
 * OC-33: `sc-5g` is `sc-5f` with the run control for Claude 5.6 (`agent-run-control.ts`): effort medium, a zoom budget that ends in a
 * `measure`, a review planned from the money left that always ends in a verdict, one calculator build a round, and a finish with the
 * last passing build where a round would have waited for a monthly ceiling. API only; the finish `f4`. Released for production
 * in OC-36 (the paid runs and the owner's approval of 2026-12-22). Its order is 4.07; its rules are asked by name (`PHOTO_MODEL_RUN_CONTROL_VERSIONS`).
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5G = 'sc-5g';
/**
 * OC-40: `sc-5h` is `sc-5g` with each photo's view named in the photo list of the system prompt (`photo-view-words.ts`): front, the
 * diagonals, the sides, the back, top, feet, close-up. Nothing else differs: the same tools, gates, lines and finish. Its order is
 * 4.08; asked by name.
 */
export const PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5H = 'sc-5h';
export const PHOTO_MODEL_PHOTO_VIEW_VERSIONS: readonly string[] = [PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5H];
export const PHOTO_MODEL_RUN_CONTROL_VERSIONS: readonly string[] = [PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5G, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5H];
/** The versions that ask for product masks, by name. */
export const PHOTO_MODEL_PERCEPTION_VERSIONS: readonly string[] = [PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5F, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5G, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5H];
/**
 * OC-30 step 6b: the versions whose `finish` asks for one patch out of a lamp's sheen, the part a patch lies on and the way the grain
 * runs, by name. The finish `f4` uses all three for every version with material selection, whenever it has them.
 */
export const PHOTO_MODEL_GRAIN_WORD_VERSIONS: readonly string[] = [PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5F, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5G, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5H];
/**
 * The versions with material selection, named one by one and never "sc-4h or later": a later version that was made without it
 * (`sc-5a`) must not take it by its place in the order. A version that is to have it is added here on purpose.
 */
export const PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS: readonly string[] = [PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4H, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5E, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5F, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5G, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5H];
/** Whether a run of this version, finished with this finish, has code pick its library materials. The one test for it. */
export const selectsMaterials = (promptVersion: string, finish: string | null | undefined): boolean => finish === 'f4' && PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS.includes(promptVersion);
/**
 * The DETAILED prompt versions a deployment may enrol new runs with (`PHOTO_MODEL_DETAILED_PROMPT_VERSION`): the append-only
 * ones (OC-31). A run recorded with an earlier version keeps it, texts and behaviour, for every later round.
 */
export const PHOTO_MODEL_DETAILED_PROMPT_VERSIONS = [
  PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C,
  PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4E, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4F, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4H,
  PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5A, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5B, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5E, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5F,
  PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5G, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5H,
] as const;
export type PhotoModelDetailedPromptVersion = (typeof PHOTO_MODEL_DETAILED_PROMPT_VERSIONS)[number];
/**
 * OC-27 0.2: a DETAILED prompt version's order (`sc-<n>`: n), or null for any other value (a FAST `pm-*`, an unknown string).
 * OC-27 §4.2a: a part of a version (`sc-<n><letter>`, one lowercase letter) comes after `sc-<n-1>` and before `sc-<n>`, in
 * letter order (`sc-4a` is 3.01): it keeps every gate of the versions before it, and `sc-4` keeps all of its parts.
 */
export function detailedPromptOrder(version: string): number | null {
  const match = /^sc-([1-9]\d{0,3})([a-z])?$/.exec(version);
  if (!match) return null;
  return match[2] ? Number(match[1]) - 1 + (match[2].charCodeAt(0) - 96) / 100 : Number(match[1]);
}
/**
 * OC-27 0.2: whether `version` is the DETAILED version `min` or a later one (`sc-4` keeps every gate of `sc-2` and `sc-3`).
 * False when either is not an `sc-<n>` version.
 */
export function promptVersionAtLeast(version: string, min: string): boolean {
  const have = detailedPromptOrder(version);
  const need = detailedPromptOrder(min);
  return have !== null && need !== null && have >= need;
}
/**
 * OC-17: whether this build has a runner for DETAILED runs. True since part A2 (the agent loop, `agent-loop.ts`). While it
 * was false (part A1) no vendor was offered DETAILED (`PhotoModelService.enginesFor` answered FAST only, whatever the switch
 * and the vendor list said). It stays the one place to take DETAILED out of a build; the deployment's own conditions are
 * the switch, the vendor list and the forma reference (`PhotoModelService.detailedRunnerReady`).
 */
export const PHOTO_MODEL_DETAILED_RUNNER_READY: boolean = true;
/** The lease margin the client demands between a call's deadline and its lease's end (`ai.client.ts`). */
const LEASE_MARGIN_MS = 5_000;

export type PhotoModelGate =
  | 'ON' | 'OFF' | 'AI_NOT_CONFIGURED' | 'CAPTURE_BUDGET_ZERO' | 'BUILD_BUDGET_ZERO' | 'NO_REVIEW_STORAGE' | 'NO_EVIDENCE_STORAGE' | 'CONSENT_TEXT_UNRELEASED'
  | 'LEASE_TOO_SHORT';

export interface PhotoModelGateInput {
  enabled: boolean;
  /** The provider's key is set (`ANTHROPIC_API_KEY`). Without it every call would fail as AI_NOT_CONFIGURED after a run was started. */
  aiKey: boolean;
  captureBudgetMicroUsd: bigint;
  vendorBudgetMicroUsd: bigint;
  buildBudgetMicroUsd: bigint;
  reviewStorage: boolean;
  evidenceStorage: boolean;
  /** The OBJECT_CAPTURE text product photos need (version 2) can be granted here (`isObjectCapturePurposeReleased`). */
  consentTextReleased: boolean;
}

/** The longest deadline of a paid call of the job, in ms. */
export const PHOTO_MODEL_LONGEST_CALL_MS = Math.max(...Object.values(PHOTO_MODEL_CALL_LIMITS).map((limit) => limit.timeoutMs));

/**
 * Spec D8, D11, D3: nothing is enrolled, claimed or started unless the switch is on, the provider's key is set, every ceiling a build call must fit is
 * above zero, both private buckets are set, the consent text for product photos is grantable here, and the `build` lease
 * and the row lease outlive the longest call (as the judge refuses to start on too short a lease). Rows wait meanwhile.
 */
export function photoModelGate(input: PhotoModelGateInput): PhotoModelGate {
  if (!input.enabled) return 'OFF';
  if (PHOTO_MODEL_LEASE_TTL_MS < PHOTO_MODEL_LONGEST_CALL_MS + LEASE_MARGIN_MS || PHOTO_MODEL_ROW_LEASE_SECONDS * 1000 < PHOTO_MODEL_LEASE_TTL_MS) return 'LEASE_TOO_SHORT';
  if (!input.aiKey) return 'AI_NOT_CONFIGURED';
  if (input.captureBudgetMicroUsd <= 0n || input.vendorBudgetMicroUsd <= 0n) return 'CAPTURE_BUDGET_ZERO';
  if (input.buildBudgetMicroUsd <= 0n) return 'BUILD_BUDGET_ZERO';
  if (!input.reviewStorage) return 'NO_REVIEW_STORAGE';
  if (!input.evidenceStorage) return 'NO_EVIDENCE_STORAGE';
  if (!input.consentTextReleased) return 'CONSENT_TEXT_UNRELEASED';
  return 'ON';
}

/**
 * What the log says once at start while the switch is on (settings by name, never a value that is a secret):
 *  - the build ceiling is 0: every build call is refused;
 *  - the vendor's monthly ceiling is below the product budget plus one worst-case call (1.04 USD): one product at its cap
 *    cannot finish inside a month, because the client refuses a call whose worst case would cross the vendor's ceiling;
 *  - nobody is on the list: the routes answer 403 for every vendor.
 */
export function photoModelStartWarnings(input: {
  enabled: boolean; gate: PhotoModelGate; buildBudgetMicroUsd: bigint; vendorBudgetMicroUsd: bigint; productBudgetMicroUsd: bigint; allowedVendors: number;
  /** OC-36: DETAILED is switched on but its forma reference cannot be read: every run would quietly be FAST. */
  detailedWithoutForma?: boolean;
}): string[] {
  if (!input.enabled) return [];
  const warnings: string[] = [];
  if (input.gate !== 'ON') warnings.push(`Photo model enabled but idle: ${input.gate}.`);
  if (input.buildBudgetMicroUsd <= 0n) warnings.push('AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD is 0: every build call is refused and runs wait for budget.');
  if (input.vendorBudgetMicroUsd < input.productBudgetMicroUsd + PHOTO_MODEL_CALL_WORST_MICRO_USD) {
    warnings.push('AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD is below PHOTO_MODEL_PRODUCT_BUDGET_USD + 1.04: one product at its cap does not fit in a vendor\'s month, its run will wait for the next month.');
  }
  if (input.allowedVendors === 0) warnings.push('PHOTO_MODEL_VENDOR_IDS is empty: the photo-model routes are open for nobody.');
  if (input.detailedWithoutForma) warnings.push('PHOTO_MODEL_DETAILED_ENABLED is on but PHOTO_MODEL_FORMA_SPEC_PATH cannot be read: DETAILED is offered to nobody.');
  return warnings;
}

/**
 * OC-27 0.5 (2): the shape of the provider key at API start, logged as one of three words (never any part of the value). No
 * provider call is made: a well-formed key can still be refused (AI_PROVIDER_AUTH at the first call). Well formed: no
 * surrounding whitespace and Anthropic's `sk-ant-` prefix followed by at least 20 key characters.
 */
export type AiKeyShape = 'MISSING' | 'MALFORMED' | 'WELL_FORMED';
export function aiKeyShapeOf(key: string | null | undefined): AiKeyShape {
  if (!key || !key.trim()) return 'MISSING';
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key) ? 'WELL_FORMED' : 'MALFORMED';
}

/** The provider's own endpoint (the config's default for an empty AI_BASE_URL): only its keys have the `sk-ant-` shape. */
export const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com';

/**
 * OC-27 0.5 (2): the API-start line about the provider key. A missing key is an ERROR (every call fails as
 * AI_NOT_CONFIGURED). The shape is judged only against Anthropic's own endpoint: behind another AI_BASE_URL (a proxy, a
 * gateway) a key of another shape may be right, so it is reported at info as set and not checked.
 */
export function aiKeyStartLine(key: string | null | undefined, baseUrl: string | null | undefined): { level: 'log' | 'error'; aiKey: AiKeyShape | 'NOT_CHECKED'; message: string } {
  const shape = aiKeyShapeOf(key);
  if (shape === 'MISSING') return { level: 'error', aiKey: shape, message: 'Photo model: the AI provider key (ANTHROPIC_API_KEY) is missing; every call will fail as AI_NOT_CONFIGURED.' };
  const anthropic = !baseUrl || baseUrl.replace(/\/+$/, '') === ANTHROPIC_DEFAULT_BASE_URL;
  if (!anthropic) return { level: 'log', aiKey: 'NOT_CHECKED', message: 'Photo model: the AI provider key is set; its shape is not checked (AI_BASE_URL is not Anthropic\'s endpoint).' };
  return shape === 'WELL_FORMED'
    ? { level: 'log', aiKey: shape, message: 'Photo model: the AI provider key is set and well formed (not verified with the provider).' }
    : { level: 'error', aiKey: shape, message: 'Photo model: the AI provider key (ANTHROPIC_API_KEY) is malformed; calls will likely fail as AI_PROVIDER_AUTH.' };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The draft a repair answer carries. `repairTask` asks for a review object with the corrected blueprint in `revised`; a
 * model that answers with the blueprint itself is taken at its word. Only the draft is kept: the review's other fields
 * (its score among them, plan rule 21) are dropped here and never stored.
 */
export function draftOfRepairAnswer(json: unknown): Record<string, unknown> | null {
  if (!isObject(json)) return null;
  if ('revised' in json) return isObject(json.revised) ? json.revised : null;
  return json;
}

/** A draft the stores can take: a JSON object without a `score` key at any depth (the stores refuse one, plan rule 21). */
export function storableDraft(value: unknown): Record<string, unknown> | null {
  return isObject(value) && !hasScoreKey(value) ? value : null;
}

/**
 * Every check code whose row can ask (`question: true` in `assembleCheckTable`), and what the version does about it: the
 * code of the closed question it opens, or null with the reason. A test builds a table in which every such check asks and
 * fails when a code is missing here, so a check that starts to ask cannot go unanswered silently.
 *  - `PARTS_INTERSECT`, `PART_FLOATS`, `PATTERN_DIRECTION`: a yes/no question of the same code.
 *  - `SIZE_MISMATCH`: null. It is asked once, by the run, before DRAFT (D4: the one waiting rule, `waitForVendor`), never
 *    per version; the store drops it from a version's questions too.
 *  - `FRAME_END_LOOSE`: null (part 8, owner question 1). The frame layer's one fix call has already been given every loose
 *    end; what is still loose is a FAIL whose action is CORRECT (a FRAME correction, or "the product is like this"). D7's
 *    `BAR_END` choice question would be answered as an ANSWER round, which runs the revise task without the landmarks.
 *  - `PATTERN_SCALE`: null. D7 has no question for it; it asks only once calibrated, and until part 9 gives it a code and a
 *    control the vendor's row says "correct" (`vendorCheckAction`).
 */
export const CHECK_ROW_QUESTIONS: Readonly<Record<string, (typeof CHECK_QUESTION_CODES)[number] | null>> = {
  PARTS_INTERSECT: 'PARTS_INTERSECT',
  PART_FLOATS: 'PART_FLOATS',
  PATTERN_DIRECTION: 'PATTERN_DIRECTION',
  SIZE_MISMATCH: null,
  FRAME_END_LOOSE: null,
  PATTERN_SCALE: null,
};
const QUESTION_OF_ROW = CHECK_ROW_QUESTIONS;

/**
 * The size question's parameters (D4), flat and numeric so that the vendor's projection keeps them: the scan's and the
 * declared size in whole millimetres, yaw-free (the long and the short side of the footprint, and the height).
 */
export function sizeQuestionParams(size: Pick<ScanCheckInput['size'], 'scan' | 'declared'>): Record<string, number> {
  return {
    scanLongMm: Math.round(size.scan.long), scanShortMm: Math.round(size.scan.short), scanHeightMm: Math.round(size.scan.height),
    declaredLongMm: Math.round(size.declared.long), declaredShortMm: Math.round(size.declared.short), declaredHeightMm: Math.round(size.declared.height),
  };
}

/**
 * D5, D7: the closed questions a version's check table opens: one per row that asks (`question: true`; in this slice
 * exactly the FAIL rows of calibrated checks). Each is a yes/no ("is the product really like this?"); its text is the
 * client's, from the code. `params` carries numbers only: a part's id is a word of the model's and is not shown.
 */
export function checkQuestions(rows: readonly (Pick<CheckRow, 'code' | 'question' | 'detail'> & Partial<Pick<CheckRow, 'level'>>)[]): Record<string, unknown>[] {
  const questions: Record<string, unknown>[] = [];
  for (const row of rows) {
    const code = QUESTION_OF_ROW[row.code];
    if (!row.question || !code) continue;
    // A PATTERN_DIRECTION FAIL is a tile of mirror images our own code made (the vendor's row says TEAM,
    // `vendorCheckAction`): asking the vendor "is the product like this?" about it would make our fault theirs to accept.
    if (row.code === 'PATTERN_DIRECTION' && row.level === 'FAIL') continue;
    const count = typeof row.detail.count === 'number' ? row.detail.count : 1;
    questions.push({ source: 'CHECK', code, kind: 'YES_NO', params: { count }, options: [] });
  }
  return questions;
}

/**
 * The questions of a new version: the checks' first (they block acceptance), then the model's own, read from the draft it
 * wrote (no extra call; `modelQuestionsOf` of `prompts.ts`: its `questions` list, then its `uncertain` sentences as
 * free-text questions, each dropped when it does not fit). The store keeps the first five that parse.
 */
export function versionQuestions(rows: readonly Pick<CheckRow, 'code' | 'question' | 'detail'>[], draft: unknown): unknown[] {
  return [...checkQuestions(rows).slice(0, QUESTIONS_PER_VERSION_MAX), ...modelQuestionsOf(draft)];
}

/** What the checks read of a stored scan measure. */
export interface ScanCheckInput {
  size: { verdict: 'MATCH' | 'RECORDED' | 'MISMATCH'; scan: { long: number; short: number; height: number }; declared: { long: number; short: number; height: number }; worst: number; worstDimension: 'long' | 'short' | 'height'; thresholds: { record: number; ask: number } };
  landmarksUsable: boolean;
  landmarksBlockedBy: ('YAW_UNTRUSTED' | 'FACING_UNDECIDED' | 'SIZE_MISMATCH')[];
  feet: number;
}

const BLOCKS = ['YAW_UNTRUSTED', 'FACING_UNDECIDED', 'SIZE_MISMATCH'] as const;
const triple = (value: unknown): value is { long: number; short: number; height: number } =>
  isObject(value) && [value.long, value.short, value.height].every((side) => typeof side === 'number' && Number.isFinite(side));

/**
 * The run's `scan_measure` as the worker wrote it (`{ schemaVersion: 1, …, measure }`), reduced to what the checks need:
 * the yaw-free size comparison, whether the landmarks may be used, and how many feet the scan shows. Null for no scan, a
 * scan that could not be measured, or a row that is not what the worker writes: the size is then SIZE_UNCHECKED and a
 * frame FRAME_UNMEASURED.
 */
export function scanCheckInput(scanMeasure: unknown): ScanCheckInput | null {
  if (!isObject(scanMeasure) || scanMeasure.schemaVersion !== 1 || !isObject(scanMeasure.measure)) return null;
  const { size, landmarksUsable, landmarksBlockedBy, feet } = scanMeasure.measure;
  if (!isObject(size) || !triple(size.scan) || !triple(size.declared) || !isObject(size.thresholds)) return null;
  const verdict = (['MATCH', 'RECORDED', 'MISMATCH'] as const).find((name) => name === size.verdict);
  const worstDimension = (['long', 'short', 'height'] as const).find((name) => name === size.worstDimension);
  const { record, ask } = size.thresholds;
  if (!verdict || !worstDimension || typeof size.worst !== 'number' || typeof record !== 'number' || typeof ask !== 'number') return null;
  return {
    size: { verdict, scan: size.scan, declared: size.declared, worst: size.worst, worstDimension, thresholds: { record, ask } },
    landmarksUsable: landmarksUsable === true,
    landmarksBlockedBy: (Array.isArray(landmarksBlockedBy) ? landmarksBlockedBy : []).filter((block): block is (typeof BLOCKS)[number] => BLOCKS.includes(block as never)),
    feet: Array.isArray(feet) ? feet.length : 0,
  };
}
