import { type QueryClient } from '@tanstack/react-query';
import { type SceneDocument } from '@keyif/scene-schema';
import { type ValidationResult } from '@keyif/scene-engine';
import { create } from 'zustand';
import { isApiError } from '../../api/client';
import { type Me, meQueryKey } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { costOf } from '../costOf';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore, validateEditorScene } from '../editor.store';
import { editorProductIds } from '../surfaceProducts';
import {
  acceptRequest,
  alternativesRequest,
  buildProposeBody,
  deepFreeze,
  EMPTY_FORM,
  newRequestKey,
  parseProposal,
  PIN_MAX,
  proposeRequest,
  proposalReceiptRequest,
  type ProposeForm,
  newVariation,
  sameBody,
  submitBlockers,
} from './ai.api';
import {
  type AcceptRequest,
  type BriefImage,
  type AiProposal,
  type AiSelection,
  type ProposeBody,
} from './ai.types';
import { aiErrorView, classifyAiError, type AiErrorClass } from './aiErrors';
import {
  acceptedSuggestionItems,
  buildReview,
  initialSelection,
  type ReviewModel,
  type ReviewRow,
  setSwap,
  UNSAFE_WARNING_CODES,
} from './aiReview';
import { deleteResume, readResume, type ResumeEntry, writeResume } from './aiResume';
import { AiMergeError, mergeAiProposal, newBlockIssues, newWarningIssues, sameJson, unmergeablePlanItemIds } from './mergeProposal';
import i18n from '../../i18n';

/** AI-15: the designer notes come in the UI language (anything but English is Turkish, the server default). */
const uiNoteLocale = (): 'tr' | 'en' => (i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'tr');

export { aiErrorView };

/** At most this many sends in any rolling window; the route throttle is 5 per minute and also counts replays. */
export const SEND_BUDGET = 4;
export const BUDGET_WINDOW_MS = 60_000;
/** Offsets (from the first send of a round) of the automatic resends after an unknown outcome. */
export const AUTO_OFFSETS_MS = [0, 5_000, 20_000, 40_000] as const;
export const BUSY_WAIT_MS = 15_000;
export const BUSY_MAX_MS = 120_000;
/** The product batch of the review gets this long before the review shows its error (with a way out). */
export const PRODUCTS_TIMEOUT_MS = 20_000;
/**
 * AI-17: the server deadline is 80 s (counted from its request start, the solve reserve inside it) plus a 2 s grace and the
 * finalize. The live API sits behind a Cloudflare Tunnel that ends an origin response at ~100 s (HTTP 524), so the client gives
 * up just before that, at 98 s. The mobile app's propose goes through the same WebView fetch.
 */
export const CLIENT_TIMEOUT_MS = 98_000;
/** Validation of a phone-sized preview is debounced; desktops validate at once. */
export const VALIDATION_DEBOUNCE_MS = 150;

export type AiPanelPhase = 'idle' | 'pending' | 'review' | 'error' | 'applied';

export interface AiRequest {
  designId: string;
  requestKey: string;
  body: ProposeBody;
  sentAt: number;
  attempts: number;
  receiptOnly?: true;
}

export interface AltCard {
  productId: string;
  unitPrice: number;
  /** Cost change of the whole merged preview if this card is chosen. */
  deltaTry: number | null;
  fits: boolean;
  overBudget: boolean;
}
export interface AltState {
  status: 'loading' | 'ready' | 'error';
  cards: AltCard[];
  seen: string[];
  more: boolean;
  noTarget: boolean;
}

export interface AppliedInfo {
  itemCount: number;
  finishCount: number;
  itemIds: string[];
  totalTry: number;
  /** AI-20b (web review 2): approved existing-item suggestions applied in the same commit (never hidden in "0 ürün"). */
  suggestionCount: number;
  /** PICK_ONLY object rows, offered with "Ekle" after the apply. */
  picked: ReviewRow[];
  /** The scene right after the apply commit; "Geri al" shows only while it is still the current one. */
  scene: SceneDocument;
}

export interface AiState {
  designId: string | null;
  phase: AiPanelPhase;
  form: ProposeForm;
  request: AiRequest | null;
  /** `retry` = resending the same request, `busy` = waiting for our own running request. */
  pendingNote: 'none' | 'retry' | 'busy';
  /** When the current round started (for the progress text). */
  pendingSince: number;
  error: { klass: AiErrorClass; error: unknown } | null;
  proposal: AiProposal | null;
  /** The proposal was fetched from a stored receipt (nothing was charged this time). */
  replayedNote: boolean;
  productsStatus: 'idle' | 'loading' | 'ready' | 'error';
  review: ReviewModel | null;
  selection: AiSelection;
  previewScene: SceneDocument | null;
  previewValidation: ValidationResult | null;
  /**
   * AI-20b (architect review 4, web review 1): the approved existing-item suggestions add an unsafe issue (an overlap, a door or
   * walkway clearance; a walkway warning names no item) that the same selection without them does not have. Blocks "Uygula".
   */
  suggestionUnsafe: boolean;
  /** AI-20b (web review 4): the suggestion whose swap failed on the merged scene (its row shows why), else null. */
  previewErrorSuggestion: string | null;
  previewError: 'swap' | 'products' | null;
  /** The scene changed after the request was built (a resumed request). */
  drift: boolean;
  resume: ResumeEntry | null;
  /** Key of the last request whose proposal reached the review in this session; its resume entry is resolved. */
  resolvedKey: string | null;
  /** The last submit was refused because an earlier request is still unresolved (fetch it or discard it first). */
  resumeBlocked: boolean;
  applied: AppliedInfo | null;
  alts: Record<string, AltState>;
  /** "Hepsini yerleştirt" is waiting in the applied view for its confirmation. */

  setForm: (patch: Partial<ProposeForm>) => void;
  refreshResume: () => void;
  submit: (photos?: readonly BriefImage[]) => boolean;
  fetchResume: () => void;
  retrySame: () => void;
  renew: () => void;
  /** "Yeniden öner": a NEW request (new key, 1 allowance) with the same form. */
  again: () => void;
  /** Drops the stored unresolved request on purpose ("Yoksay"). */
  discardResume: () => void;
  later: () => void;
  backToForm: () => void;
  discard: () => void;
  retryProducts: () => void;
  setSelection: (next: AiSelection) => void;
  /** The review's validation again: the check learnt something (a table model arrived). */
  revalidatePreview: () => void;
  applySelected: (approvedPartialIntent?: boolean) => { ok: true } | { ok: false; reason: string };
  loadAlternatives: (rowId: string, more?: boolean) => Promise<void>;
  chooseAlternative: (rowId: string, productId: string | null) => void;
  closeAlternatives: (rowId: string) => void;
  placePicked: () => void;
  reset: () => void;
  /** A suspended WebView came back: bring a waiting resend forward (never beyond the send budget). */
  pokeSchedule: () => void;
}

// ───────────────────────────── module state (not reactive) ─────────────────────────────

let queryClient: QueryClient | null = null;
let controller: AbortController | null = null;
let attemptId = 0;
let sendTimes: number[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let scheduledAt: number | null = null;
let roundStart = 0;
let validationTimer: ReturnType<typeof setTimeout> | null = null;
let productsRun = 0;
/** Consumed by the FIRST send only; never observable through the reactive/resumable job state. */
/** RD-3: set by `again()` for a FULL_ROOM form, consumed by the next new-key submit. */
let pendingVariation: string | null = null;
let pendingPhotos: { requestKey: string; images: BriefImage[] } | null = null;

export const bindAiQueryClient = (qc: QueryClient | null) => {
  queryClient = qc;
};

const userId = () => useAuthStore.getState().principal?.id ?? null;
const editor = () => useEditorStore.getState();

function initialState(designId: string | null): Pick<
  AiState,
  | 'designId' | 'phase' | 'form' | 'request' | 'pendingNote' | 'pendingSince' | 'error' | 'proposal' | 'replayedNote' | 'productsStatus'
  | 'review' | 'selection' | 'previewScene' | 'previewValidation' | 'suggestionUnsafe' | 'previewErrorSuggestion' | 'previewError' | 'drift' | 'resume' | 'resolvedKey' | 'resumeBlocked'
  | 'applied' | 'alts'
> {
  return {
    designId,
    phase: 'idle',
    form: EMPTY_FORM,
    request: null,
    pendingNote: 'none',
    pendingSince: 0,
    error: null,
    proposal: null,
    replayedNote: false,
    productsStatus: 'idle',
    review: null,
    selection: { removedSlots: new Set(), removedItems: new Set(), skipBaseboard: false, skipLightPreset: false, swaps: {}, acceptedSuggestions: new Set() },
    previewScene: null,
    previewValidation: null,
    suggestionUnsafe: false,
    previewErrorSuggestion: null,
    previewError: null,
    drift: false,
    resume: null,
    resolvedKey: null,
    resumeBlocked: false,
    applied: null,
    alts: {},
  };
}

function clearTimers() {
  if (timer) clearTimeout(timer);
  timer = null;
  scheduledAt = null;
  if (validationTimer) clearTimeout(validationTimer);
  validationTimer = null;
}

/** Aborts the running fetch and makes its settlement a no-op. */
function supersede() {
  pendingPhotos = null;
  attemptId += 1;
  controller?.abort();
  controller = null;
}

function isTouch(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(hover: none), (pointer: coarse)').matches
    : false;
}

/** When the next send may go out without more than `SEND_BUDGET` in the last rolling minute. */
export function budgetFreeAt(now: number): number {
  const recent = sendTimes.filter((t) => t > now - BUDGET_WINDOW_MS);
  return recent.length < SEND_BUDGET ? now : recent[recent.length - SEND_BUDGET]! + BUDGET_WINDOW_MS;
}

export const useAiStore = create<AiState>()((set, get) => {
  // ── sending ──

  const schedule = (at: number) => {
    if (timer) clearTimeout(timer);
    const target = Math.max(at, budgetFreeAt(Date.now()));
    scheduledAt = target;
    timer = setTimeout(() => {
      timer = null;
      scheduledAt = null;
      void send();
    }, Math.max(0, target - Date.now()));
  };

  const showError = (klass: AiErrorClass, error: unknown) => {
    clearTimers();
    const req = get().request;
    const dropKey = klass.code === 'VERSION_CONFLICT' || klass.code === 'AI_IDEMPOTENCY_CONFLICT';
    // `renew` keeps the entry too: the old request may still be running; the next write replaces it.
    const keepEntry = klass.kind !== 'definitive' || klass.action === 'retry' || klass.action === 'renew';
    if (!keepEntry && req) deleteResume(userId(), req.designId);
    editor().setAiPhase('idle');
    set({
      phase: 'error',
      error: { klass, error },
      pendingNote: 'none',
      ...(dropKey ? { request: null } : {}),
    });
    if (keepEntry) get().refreshResume();
  };

  const applyAllowance = (remaining: number) => {
    if (!queryClient) return;
    queryClient.setQueryData<Me>(meQueryKey, (me) =>
      // S6: `allowance.remaining` of a proposal is the credit pool left after it.
      me ? { ...me, entitlements: { ...me.entitlements, credits: { ...me.entitlements.credits, total: remaining } } } : me,
    );
    void queryClient.invalidateQueries({ queryKey: meQueryKey });
  };

  const onUnknown = (klass: AiErrorClass, error: unknown) => {
    const req = get().request;
    if (!req) return;
    const now = Date.now();
    const sends = req.attempts;
    if (klass.code === 'AI_BUSY' && sends >= 2) {
      // Our own earlier request is still running on the server: wait for it, within the send budget.
      if (now - roundStart > BUSY_MAX_MS) return showError(klass, error);
      set({ pendingNote: 'busy' });
      return schedule(now + BUSY_WAIT_MS);
    }
    const offset = AUTO_OFFSETS_MS[sends];
    if (offset === undefined) return showError(klass, error);
    set({ pendingNote: 'retry' });
    schedule(Math.max(now, roundStart + offset));
  };

  const send = async () => {
    const req = get().request;
    if (!req || get().phase !== 'pending') return;
    controller?.abort();
    const ctrl = new AbortController();
    controller = ctrl;
    const id = ++attemptId;
    sendTimes = [...sendTimes.filter((t) => t > Date.now() - BUDGET_WINDOW_MS), Date.now()];
    set({ request: { ...req, attempts: req.attempts + 1 } });
    const timeout = setTimeout(() => ctrl.abort(), CLIENT_TIMEOUT_MS);
    let raw: unknown;
    try {
      const photos = pendingPhotos?.requestKey === req.requestKey ? pendingPhotos.images : null;
      pendingPhotos = null;
      raw = photos
        ? await proposeRequest(req.designId, { ...req.body, images: photos, imageConsent: true }, ctrl.signal)
        : req.receiptOnly ? await proposalReceiptRequest(req.designId, req.requestKey, ctrl.signal)
          : await proposeRequest(req.designId, req.body, ctrl.signal);
    } catch (error) {
      clearTimeout(timeout);
      if (id !== attemptId) return; // superseded: only the latest attempt's settlement counts
      const klass = classifyAiError(error, editor().version);
      if (klass.kind === 'unknown') onUnknown(klass, error);
      else showError(klass, error);
      return;
    }
    clearTimeout(timeout);
    if (id !== attemptId) return;
    onSuccess(raw, req);
  };

  const onSuccess = (raw: unknown, req: AiRequest) => {
    const proposal = parseProposal(raw);
    if (!proposal) return showError({ kind: 'display', code: 'UNREADABLE', status: 200, action: 'retry' }, null);
    if (proposal.designId !== req.designId || editor().designId !== req.designId) {
      // A result for another design is only ever kept in the resume entry (already written).
      return get().reset();
    }
    clearTimers();
    applyAllowance(proposal.allowance.remaining);
    editor().setAiPhase('review');
    set({
      phase: 'review',
      proposal,
      replayedNote: proposal.replayed,
      error: null,
      pendingNote: 'none',
      productsStatus: 'loading',
      review: null,
      alts: {},
      applied: null,
      resolvedKey: req.requestKey,
    });
    void loadProducts();
  };

  const loadProducts = async () => {
    const { proposal } = get();
    const room = editor().room;
    if (!proposal) return;
    const run = ++productsRun;
    if (!room) return set({ productsStatus: 'error' });
    const ids = new Set<string>(editorProductIds(proposal.scene, room));
    for (const slot of proposal.slots) if (slot.productId) ids.add(slot.productId);
    for (const d of proposal.band?.downgrades ?? []) ids.add(d.toProductId);
    // AI-07 E6f: the suggested door/window products (named in the review and the applied card).
    for (const r of proposal.openingResizes ?? []) ids.add(r.productId);
    // AI-20b: the products existing-item suggestions swap in (named and trial-swapped in the review).
    for (const s of proposal.existingSuggestions ?? []) if (s.swap) ids.add(s.swap.productId);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const products = await Promise.race([
        fetchProductsBatch([...ids]),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('PRODUCTS_TIMEOUT')), PRODUCTS_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timeout);
      if (run !== productsRun || get().proposal !== proposal) return;
      editor().addProducts(products);
      initReview();
    } catch {
      clearTimeout(timeout);
      if (run !== productsRun) return;
      set({ productsStatus: 'error' });
    }
  };

  const allowMoveOf = (req: AiRequest | null) =>
    req?.body.mode === 'PLACE_ONLY' && req.body.allowMoveManual === true;

  const initReview = () => {
    const { proposal, request } = get();
    const { scene, room, products } = editor();
    if (!proposal || !scene || !room) return set({ productsStatus: 'error' });
    const baseline = request?.body.scene ?? null;
    const drift = baseline ? !sameJson(baseline, scene) : false;
    // AI-20b (architect review 4): with drift every existing-item suggestion row is disabled (the server checked the request scene).
    const review = buildReview({ proposal, current: scene, room, allowMove: allowMoveOf(request), products, drift });
    set({
      productsStatus: 'ready',
      review,
      selection: initialSelection(review, { current: scene, products, baseline }),
      drift,
    });
    recomputePreview();
  };

  // ── preview ──

  const mergeWith = (selection: AiSelection): SceneDocument | null => {
    const { proposal, request } = get();
    const { scene, room, products, curtainLayersEnabled } = editor();
    if (!proposal || !scene || !room) return null;
    return mergeAiProposal({
      current: scene,
      proposal,
      selection,
      room,
      products,
      curtainLayersEnabled,
      allowMove: allowMoveOf(request),
      baseline: request?.body.scene,
    });
  };

  const validate = (merged: SceneDocument): ValidationResult | null => {
    const { room, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline } = editor();
    return room
      ? validateEditorScene(room, merged, products, validationBaseline, surfaceValidationBaseline, customFurnitureBaseline)
      : null;
  };

  /** The same selection without suggestions, validated: what the approved suggestions alone add must be safe. */
  const suggestionsUnsafe = (selection: AiSelection, withThem: ValidationResult): boolean => {
    if (selection.acceptedSuggestions.size === 0) return false;
    let base: SceneDocument | null;
    try {
      base = mergeWith({ ...selection, acceptedSuggestions: new Set() });
    } catch {
      return false;
    }
    const scene = editor().scene;
    const baseValidation = base === null || base === scene ? editor().validation : validate(base);
    const fresh = [...newBlockIssues(baseValidation, withThem), ...newWarningIssues(baseValidation, withThem)];
    return fresh.some((issue) => issue.severity === 'BLOCK' || UNSAFE_WARNING_CODES.has(issue.code));
  };

  const recomputePreview = () => {
    if (validationTimer) clearTimeout(validationTimer);
    validationTimer = null;
    const { phase, selection } = get();
    if (phase !== 'review') return;
    let merged: SceneDocument | null;
    try {
      merged = mergeWith(selection);
    } catch (error) {
      const failed = error instanceof AiMergeError && error.message.startsWith('suggestion:') ? error.message.slice('suggestion:'.length) : null;
      set({ previewScene: null, previewValidation: null, suggestionUnsafe: false, previewErrorSuggestion: failed, previewError: error instanceof AiMergeError && error.code === 'PRODUCT_MISSING' ? 'products' : 'swap' });
      editor().setAiPreview(null, null);
      return;
    }
    if (merged === null || merged === editor().scene) {
      set({ previewScene: null, previewValidation: null, suggestionUnsafe: false, previewErrorSuggestion: null, previewError: null });
      editor().setAiPreview(null, null);
      return;
    }
    const scene: SceneDocument = merged;
    set({ previewScene: scene, previewError: null, previewErrorSuggestion: null });
    const run = () => {
      validationTimer = null;
      if (get().previewScene !== scene) return;
      const validation = validate(scene);
      set({ previewValidation: validation, suggestionUnsafe: validation ? suggestionsUnsafe(selection, validation) : false });
      editor().setAiPreview(scene, validation);
    };
    // Validation is the heavy part (the walkway check): phones wait for the toggling to settle.
    if (isTouch()) {
      set({ previewValidation: null });
      editor().setAiPreview(scene, null);
      validationTimer = setTimeout(run, VALIDATION_DEBOUNCE_MS);
    } else run();
  };

  // ── a request ──

  const start = (request: AiRequest, options: { persist: boolean; photos?: readonly BriefImage[] }) => {
    supersede();
    if (options.photos?.length) pendingPhotos = { requestKey: request.requestKey, images: options.photos.map((photo) => ({ ...photo })) };
    clearTimers();
    roundStart = Date.now();
    editor().setAiPhase('pending');
    set({
      phase: 'pending',
      request,
      pendingSince: roundStart,
      error: null,
      pendingNote: 'none',
      proposal: null,
      review: null,
      previewScene: null,
      previewValidation: null,
      previewError: null,
      productsStatus: 'idle',
      alts: {},
      applied: null,
      replayedNote: false,
      drift: false,
    });
    const user = userId();
    if (options.persist && user) writeResume(user, request.designId, { userId: user, requestKey: request.requestKey, body: request.body, sentAt: request.sentAt, ...(request.receiptOnly ? { receiptOnly: true } : {}) });
    schedule(Date.now());
  };

  /**
   * One request per body change. A new key (changed body) is refused while a stored earlier request is still unresolved:
   * it may be running or finished and charged, and a new entry would overwrite its only way back.
   */
  const submitRequest = (supersedeUnresolved: boolean, photos?: readonly BriefImage[]): boolean => {
    const s = get();
    const ed = editor();
    if (photos && (photos.length > 10 || (photos.length > 0 && s.form.mode === 'PLACE_ONLY'))) return false;
    if (s.phase === 'pending' || ed.aiPhase !== 'idle' || ed.readOnly || !ed.scene || !ed.designId) return false;
    const blockers = submitBlockers(s.form, {
      itemCount: ed.scene.items.length,
      hasDrafts: ed.structureDrafts !== null,
    });
    if (blockers.length > 0) return false;
    const draft = buildProposeBody({ requestKey: 'draft', baseVersion: ed.version, scene: ed.scene, form: s.form, locale: uiNoteLocale() });
    // A new key only when the body changed.
    const sameForm = !photos?.length && !s.request?.receiptOnly && s.request && s.request.designId === ed.designId && sameBody(s.request.body, draft);
    const reuse = sameForm ? s.request!.requestKey : null;
    const requestKey = reuse ?? newRequestKey();
    // RD-3: only the explicit "Yeniden öner" (`again`) asks for another option: its one-shot nonce rides on the new request.
    const variation = !reuse && s.form.mode === 'FULL_ROOM' ? pendingVariation ?? undefined : undefined;
    pendingVariation = null;
    if (!supersedeUnresolved) {
      const user = userId();
      const entry = user ? readResume(user, ed.designId) : null;
      if (entry && entry.requestKey !== requestKey && entry.requestKey !== s.resolvedKey) {
        set({ resume: entry, resumeBlocked: true });
        return false;
      }
    }
    const body = reuse && s.request ? s.request.body : deepFreeze({ ...draft, requestKey, ...(variation ? { variation } : {}) });
    set({ resumeBlocked: false });
    start({ designId: ed.designId, requestKey, body, sentAt: Date.now(), attempts: 0, ...(photos?.length ? { receiptOnly: true } : {}) }, { persist: true, ...(photos?.length ? { photos } : {}) });
    return true;
  };

  return {
    ...initialState(null),

    setForm: (patch) =>
      set((s) => {
        const modeChanged = patch.mode !== undefined && patch.mode !== s.form.mode;
        return {
          form: {
            ...s.form,
            // Consent and the internal pins are per request and per mode.
            ...(modeChanged ? { moveConsent: false, pins: [] } : {}),
            // A chat targeted move is per request: any other form edit drops it (the chat intent sets it with its own patch).
            moveItemIds: undefined,
            arrangeVariant: undefined, moveReferenceItemId: undefined, moveReferenceItemIds: undefined,
            seatingIntent: undefined, destinationHint: undefined, canonicalDestination: undefined, userRequest: undefined, extraConstraints: undefined, keepItemIds: undefined, planProposal: undefined,
            viewHeadingRad: undefined,
            ...patch,
          },
        };
      }),

    refreshResume: () => {
      const user = userId();
      const designId = editor().designId;
      const entry = user && designId ? readResume(user, designId) : null;
      set({ resume: entry, ...(entry ? {} : { resumeBlocked: false }) });
    },

    submit: (photos) => submitRequest(false, photos),

    fetchResume: () => {
      const entry = get().resume;
      const ed = editor();
      if (!entry || !ed.designId || get().phase === 'pending') return;
      set({ resumeBlocked: false });
      start(
        { designId: ed.designId, requestKey: entry.requestKey, body: deepFreeze(entry.body), sentAt: entry.sentAt, attempts: 0, ...(entry.receiptOnly ? { receiptOnly: true } : {}) },
        { persist: false },
      );
    },

    retrySame: () => {
      const req = get().request ?? null;
      if (!req) return;
      start({ ...req, attempts: 0 }, { persist: false });
    },

    // The old request may still be running (version conflicts are answered before its lease): its entry stays until
    // the new write replaces it, and this explicit new request is the one case that may skip the unresolved check.
    renew: () => {
      set({ request: null });
      submitRequest(true);
    },

    // The review was explicitly given up for a new proposal: no request is kept, so the next submit gets a new key
    // (and is charged); the old entry stays until the new body is written over it.
    again: () => {
      get().backToForm();
      set({ request: null });
      pendingVariation = get().form.mode === 'FULL_ROOM' ? newVariation() : null;
    },

    discardResume: () => {
      const entry = get().resume;
      deleteResume(userId(), editor().designId);
      const req = get().request;
      set({
        resume: null,
        resumeBlocked: false,
        ...(req && entry && req.requestKey === entry.requestKey ? { request: null } : {}),
      });
    },

    later: () => {
      supersede();
      clearTimers();
      editor().setAiPhase('idle');
      set({ phase: 'idle', pendingNote: 'none', error: null });
      get().refreshResume();
    },

    backToForm: () => {
      productsRun += 1;
      supersede();
      clearTimers();
      editor().setAiPhase('idle');
      set({
        phase: 'idle',
        error: null,
        proposal: null,
        review: null,
        previewScene: null,
        previewValidation: null,
        previewError: null,
        productsStatus: 'idle',
        alts: {},
        applied: null,
        pendingNote: 'none',
      });
      get().refreshResume();
    },

    discard: () => {
      deleteResume(userId(), get().request?.designId ?? editor().designId);
      set({ resume: null, request: null });
      get().backToForm();
    },

    retryProducts: () => {
      set({ productsStatus: 'loading' });
      void loadProducts();
    },

    revalidatePreview: () => recomputePreview(),

    setSelection: (selection) => {
      set({ selection });
      recomputePreview();
    },

    applySelected: (approvedPartialIntent = false) => {
      const { proposal, selection, request, review } = get();
      const ed = editor();
      if (!proposal || !ed.scene) return { ok: false, reason: 'editor.ai.blocked' };
      const intentStatus = proposal.intentOutcome?.status;
      // S2.3: a coordinated plan is applied only when the server called it applicable for the exact saved version the editor still shows.
      // `satisfied` follows the normal policy; `partial` (or anything that asks for approval) needs the approval of this exact preview;
      // `unsafe` and every refusal have no applicable scene and are never applied, whatever else the response says.
      const plan = proposal.plan;
      if (plan) {
        // satisfied = `applicable`; partial = `requiresApproval` with `applicable: false` (the preview scene is carried, the user must approve it).
        // S3.3: a replanned or corrected result is `satisfied` with `requiresApproval` (applicable false): it applies only with the explicit approval.
        const satisfied = plan.outcome === 'satisfied' && (plan.requiresApproval ? approvedPartialIntent === true : plan.applicable);
        const approvable = plan.outcome === 'partial' && plan.requiresApproval && approvedPartialIntent === true;
        if ((!satisfied && !approvable) || plan.baseVersion !== ed.version) return { ok: false, reason: 'editor.ai.blocked' };
        // S3.1: returned = previewed = saved. A plan item the editor cannot merge exactly (composition member, unknown item) refuses the whole apply.
        if (unmergeablePlanItemIds(proposal, ed.scene).length > 0) return { ok: false, reason: 'editor.ai.blocked' };
      }
      if (intentStatus === 'recovery_needed' || intentStatus === 'unsupported' || intentStatus === 'infeasible'
        || intentStatus === 'unresolved' || (intentStatus === 'partial' && approvedPartialIntent !== true)) {
        return { ok: false, reason: 'editor.ai.blocked' };
      }
      const before = costOf(ed.scene, ed.products, ed.room).total;
      const result = ed.applyAiProposal(proposal, selection, {
        allowMove: allowMoveOf(request),
        baseline: request?.body.scene,
      });
      if (!result.ok) return result;
      const after = editor();
      // AI-20b (D3): approved removals and cheaper swaps make the change negative; it is reported as it is (architect review 6).
      const totalTry = Math.round(costOf(after.scene!, after.products, after.room).total - before);
      const acceptedCount = acceptedSuggestionItems(review, selection).size;
      set({
        phase: 'applied',
        productsStatus: 'idle',
        previewScene: null,
        previewValidation: null,
        previewError: null,
        applied: {
          itemCount: result.value.itemIds.length,
          finishCount: result.value.finishCount,
          itemIds: result.value.itemIds,
          totalTry,
          suggestionCount: acceptedCount,
          picked: review?.picked ?? [],
          scene: after.scene!,
        },
      });
      deleteResume(userId(), proposal.designId);
      set({ resume: null });
      // S3.1: the accept is a record that the proposal was applied AND saved. It waits for the versioned save that contains exactly this
      // scene (see `settleAccept`), and says only what the user decided (the partial approval); the server derives every count itself.
      const partialApproved = approvedPartialIntent === true && (plan ? plan.outcome === 'partial' || plan.requiresApproval : intentStatus === 'partial');
      pendingAccept = { designId: proposal.designId, requestKey: request?.requestKey ?? '', scene: after.scene!, ...(partialApproved ? { approvedPartial: true as const } : {}) };
      return { ok: true };
    },

    loadAlternatives: async (rowId, more = false) => {
      const { proposal, request, review, selection, alts } = get();
      const row = review?.groups.flatMap((g) => g.rows).find((r) => r.id === rowId);
      if (!proposal || !request || !row?.slot || !row.swappable) return;
      const previous = more ? alts[rowId] : undefined;
      const seen = previous?.seen ?? [];
      set({ alts: { ...alts, [rowId]: { status: 'loading', cards: previous?.cards ?? [], seen, more: false, noTarget: false } } });
      const ed = editor();
      const preview = get().previewScene ?? ed.scene!;
      const currentCost = costOf(preview, ed.products, ed.room).total;
      const baseCost = costOf(ed.scene!, ed.products, ed.room).total;
      const added = currentCost - baseCost;
      const isObject = row.itemIds.length > 0;
      const isOpening = row.slot.target?.openingId !== undefined;
      let maxUnitPrice: number | undefined;
      // AI-14 F8 (D1): without a band there is no price cap for alternatives.
      if ((isObject || isOpening) && proposal.band) {
        const kept = isObject ? Math.max(1, row.itemIds.filter((id) => !selection.removedItems.has(id)).length) : 1;
        const headroom = (proposal.band.max - added) / kept + (row.unitPrice ?? 0);
        maxUnitPrice = Math.max(1, Math.round(headroom));
      }
      try {
        const response = await alternativesRequest(proposal.designId, {
          requestKey: request.requestKey,
          slotId: row.id,
          exclude: seen.slice(-40),
          ...(maxUnitPrice !== undefined ? { maxUnitPrice } : {}),
          limit: 3,
        });
        const ids = response.alternatives.map((a) => a.productId);
        const products = await fetchProductsBatch(ids);
        editor().addProducts(products);
        const cards: AltCard[] = [];
        for (const alt of response.alternatives) {
          const swapped = setSwap(get().selection, row, alt.productId);
          let fits = false;
          let delta: number | null = null;
          try {
            const merged = mergeWith(swapped);
            const now = editor();
            if (merged && now.room) {
              const validation = validate(merged);
              fits = validation !== null && newBlockIssues(now.validation, validation).length === 0 && now.products[alt.productId]?.available !== false;
              delta = costOf(merged, now.products, now.room).total - currentCost;
            }
          } catch {
            fits = false;
          }
          cards.push({
            productId: alt.productId,
            unitPrice: alt.unitPrice,
            deltaTry: delta,
            fits,
            overBudget: proposal.band !== null && delta !== null && added + delta > proposal.band.max,
          });
        }
        if (get().proposal !== proposal) return;
        set({
          alts: {
            ...get().alts,
            [rowId]: {
              status: 'ready',
              cards,
              seen: [...seen, ...ids],
              more: response.more,
              noTarget: false,
            },
          },
        });
      } catch (error) {
        if (get().proposal !== proposal) return;
        const noTarget =
          isApiError(error) &&
          error.code === 'VALIDATION_FAILED' &&
          typeof error.details === 'object' &&
          error.details !== null &&
          (error.details as { rule?: unknown }).rule === 'NO_TARGET';
        set({ alts: { ...get().alts, [rowId]: { status: 'error', cards: previous?.cards ?? [], seen, more: false, noTarget } } });
      }
    },

    chooseAlternative: (rowId, productId) => {
      const row = get().review?.groups.flatMap((g) => g.rows).find((r) => r.id === rowId);
      if (!row) return;
      const { [rowId]: _closed, ...alts } = get().alts;
      set({ alts });
      get().setSelection(setSwap(get().selection, row, productId));
    },

    closeAlternatives: (rowId) => {
      const { [rowId]: _closed, ...alts } = get().alts;
      set({ alts });
    },

    placePicked: () => {
      const { applied } = get();
      const ids = (applied?.picked ?? []).flatMap((row) => (row.productId ? [row.productId] : []));
      const unique = [...new Set(ids)];
      set((s) => ({
        phase: 'idle',
        applied: null,
        proposal: null,
        form: { ...s.form, mode: 'PLACE_ONLY', moveConsent: false, moveItemIds: undefined, arrangeVariant: undefined, moveReferenceItemId: undefined, moveReferenceItemIds: undefined, seatingIntent: undefined, destinationHint: undefined, canonicalDestination: undefined, userRequest: undefined, extraConstraints: undefined, keepItemIds: undefined, planProposal: undefined, pins: unique.slice(0, PIN_MAX) },
      }));
    },

    pokeSchedule: () => {
      if (timer === null || scheduledAt === null) return;
      schedule(Date.now());
    },

    reset: () => {
      productsRun += 1;
      supersede();
      clearTimers();
      const wasLocked = editor().aiPhase !== 'idle';
      if (wasLocked) editor().setAiPhase('idle');
      set({ ...initialState(editor().designId) });
      get().refreshResume();
    },
  };
});

/**
 * S3.1: an applied proposal waiting for its save. `scene` is the exact (reference-equal) editor scene the apply committed. The accept is
 * sent only by `settleAccept`, after the save of that scene succeeded, with the version that save produced.
 */
let pendingAccept: { designId: string; requestKey: string; scene: SceneDocument; approvedPartial?: true } | null = null;

/**
 * Called on every successful save (the editor's `lastSavedAt`) while an apply is pending. The save counts only when nothing was edited
 * since the apply (the editor scene is still the applied one) and nothing is unsaved (`dirty` false: a save that was already in flight
 * before the apply leaves the applied scene dirty and is not the one we wait for). If the scene is no longer the applied one, the
 * saved scene is not the proposal any more and no accept is sent (the server would refuse it with ACCEPT_SCENE_MISMATCH anyway).
 */
function settleAccept(state: { designId: string | null; scene: SceneDocument | null; dirty: boolean; version: number }) {
  const pending = pendingAccept;
  if (!pending) return;
  if (state.designId !== pending.designId || state.scene !== pending.scene) { pendingAccept = null; return; }
  if (state.dirty) return;
  pendingAccept = null;
  fireAccept(pending.designId, { requestKey: pending.requestKey, savedVersion: state.version, ...(pending.approvedPartial ? { approvedPartial: true as const } : {}) });
}

/** Fire-and-forget `AI_ACCEPT`; one retry after 5 s on a network error or 5xx. A failure never touches the editor. */
function fireAccept(designId: string, body: AcceptRequest) {
  if (!body.requestKey) return;
  const attempt = async (retry: boolean) => {
    try {
      await acceptRequest(designId, body);
    } catch (error) {
      const transient = !isApiError(error) || error.statusCode >= 500;
      if (retry && transient) setTimeout(() => void attempt(false), 5_000);
    }
  };
  void attempt(true);
}

// ── editor store wiring (once) ──

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  useEditorStore.subscribe((state, previous) => {
    // `markSaved` is the only action that stamps `lastSavedAt` and bumps the baseline sequence (two saves in one millisecond share the stamp).
    if (pendingAccept && (state.lastSavedAt !== previous.lastSavedAt || state.issueBaselineSeq !== previous.issueBaselineSeq)) settleAccept(state);
    if (state.designId !== previous.designId) {
      pendingAccept = null;
      // The panel state and the in-flight request belong to one design; the resume entry stays for later.
      useAiStore.getState().reset();
      return;
    }
    if (
      useAiStore.getState().phase === 'review' &&
      (state.scene !== previous.scene ||
        state.validationBaseline !== previous.validationBaseline ||
        state.products !== previous.products)
    ) {
      // The scene or the product cache changed under the review (e.g. a save finished): merge again.
      const ai = useAiStore.getState();
      if (ai.productsStatus === 'ready') ai.setSelection(ai.selection);
    }
  });
  // Logout, a revoked session or another user: nothing of the previous principal's request may keep running or show.
  // The resume entries stay in storage (user-scoped) so the same user can fetch a paid proposal after signing in again.
  useAuthStore.subscribe((state, previous) => {
    if ((state.principal?.id ?? null) !== (previous.principal?.id ?? null)) useAiStore.getState().reset();
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') useAiStore.getState().pokeSchedule();
    });
  }
}
wire();

/** Test hook: back to a clean slate (timers, send history, state). */
export function resetAiStoreForTests() {
  supersede();
  clearTimers();
  sendTimes = [];
  productsRun += 1;
  queryClient = null;
  useAiStore.setState({ ...initialState(null) });
}

/** Aborts nothing: exposes whether a resend is waiting (tests). */
export const hasScheduledSend = () => scheduledAt !== null;

