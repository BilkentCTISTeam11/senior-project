import { create } from 'zustand';
import type { MatchSnapshot, DecisionPatch } from './match.api';
import { patchMatchDecisions } from './match.api';
import { MATCH_STATES, type MatchDesignDecisions, type MatchProposal } from './matchTypes';

const RETRY_FIRST_MS = 4_000;
const RETRY_MAX_MS = 60_000;
const MAX_PENDING = 256;

/**
 * M9-4 P1c: what the match UI shows (banner, review sheet). Driven by `useMatchProposal`; nothing here is saved in the design.
 * The review decisions are written optimistically and PATCHed in one batch after a short pause.
 */
export interface MatchUiState {
  roomId: string | null;
  designId: string | null;
  /** 404 MATCH_DISABLED (server flag off or no ROOM_DETECTOR): no match UI for the session. */
  disabled: boolean;
  status: MatchSnapshot['status'];
  runId: string | null;
  /** The newest run's error code (FAILED runs). */
  errorCode: string | null;
  stale: boolean;
  proposal: MatchProposal | null;
  /** The surface lane of the last proposal shown in this session: a tray chip still finds its carrier while a new run is queued (the proposal is null then). */
  lastSurface: MatchProposal['surface'] | null;
  design: MatchDesignDecisions | undefined;
  /** The automatic apply happened: its placed items and the scene it produced (for "Geri al"). */
  auto: { itemIds: string[]; appliedScene: unknown } | null;
  /** A notice for the banner: the apply was skipped, the save failed, the sheet was opened on purpose. */
  notice: 'saveFailed' | 'pending' | null;
  /** The banner and its auto-apply summary are dismissed for this design. */
  bannerDismissed: boolean;
  /** The 5-minute poll ended while the run was still computing. */
  gaveUp: boolean;
  /** Decisions that could not be sent yet: they stay on this device and are sent again. */
  decisionsUnsaved: boolean;
  reset: (roomId: string | null, designId: string | null) => void;
  setSnapshot: (s: MatchSnapshot) => void;
  setDisabled: () => void;
  setAuto: (auto: MatchUiState['auto']) => void;
  setNotice: (notice: MatchUiState['notice']) => void;
  dismissBanner: () => void;
  setGaveUp: (gaveUp: boolean) => void;
  /** A pick of a door or window is running (one at a time; every opening action is disabled meanwhile). */
  pickBusy: boolean;
  setPickBusy: (busy: boolean) => void;
  /** Records review decisions: local state at once, the PATCH after 400 ms (batched; undelivered ones are kept and retried). */
  decide: (entries: DecisionPatch[], runId?: string | null) => void;
}

const empty = { pickBusy: false, disabled: false, status: 'NONE' as const, runId: null, errorCode: null, stale: false, proposal: null, lastSurface: null, design: undefined, auto: null, notice: null, bannerDismissed: false, gaveUp: false, decisionsUnsaved: false };
/** A decision remembers the run the sheet showed when it was made: a pick that changes the room starts a new run before the batch is sent. */
type Queued = DecisionPatch & { runId: string | null; tries?: number };
/** Waiting to be sent (new decisions and the ones a failed send put back). */
let queue: Queued[] = [];
/** The batch being sent: it stays part of the local state until the PATCH resolves (a snapshot in that window must not flicker it back). */
let inflight: Queued[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = RETRY_FIRST_MS;
let sending = false;

// ---- Persistence: a decision that could not be sent survives a reload (per design, localStorage, every access guarded) ----
const storageKey = (designId: string) => `keyif.match.pending.${designId}`;
function persist(designId: string | null, list: readonly Queued[]): void {
  if (!designId) return;
  try {
    if (list.length === 0) localStorage.removeItem(storageKey(designId));
    else localStorage.setItem(storageKey(designId), JSON.stringify(list.slice(-MAX_PENDING)));
  } catch {
    // storage unavailable: the in-memory queue still retries for this session
  }
}
function load(designId: string): Queued[] {
  try {
    const raw = localStorage.getItem(storageKey(designId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is Queued => typeof e === 'object' && e !== null && typeof (e as Queued).capturedId === 'string' && MATCH_STATES.includes((e as Queued).state)).slice(-MAX_PENDING);
  } catch {
    return [];
  }
}
const save = () => persist(useMatchStore.getState().designId, [...inflight, ...queue]);

const statusOf = (error: unknown): number | null =>
  typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode: unknown }).statusCode === 'number' ? (error as { statusCode: number }).statusCode : null;

/** A request that never answers must not block every later send: it counts as a failed send (the merge on the server is idempotent). */
function withTimeout<T>(p: Promise<T>, ms = 20_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

function scheduleRetry(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flush();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
}

/** Puts undelivered decisions back (for the design they belong to) and arms the retry. */
function requeue(designId: string, list: Queued[]): void {
  if (list.length === 0) return;
  if (useMatchStore.getState().designId === designId) {
    queue = [...list, ...queue];
    save();
    useMatchStore.setState({ decisionsUnsaved: true });
    scheduleRetry();
  } else {
    persist(designId, [...list, ...load(designId)]);
  }
}

/**
 * Sends the queue. Never drops a decision silently: offline or a server error keeps it (persisted, retried with a growing pause, on `online`, on
 * the tab coming back, on every snapshot and on "Tekrar dene"); a "run gone" (404) is sent again on the current run, a few times; only a refusal
 * that cannot change (400, 413) discards the entry, with a console warning.
 */
async function flush(): Promise<void> {
  const { roomId, designId, runId: currentRun } = useMatchStore.getState();
  if (timer) { clearTimeout(timer); timer = null; }
  if (!roomId || !designId || queue.length === 0 || sending) return;
  const entries = queue;
  queue = [];
  // Last write per object wins inside one batch; each batch goes to the run its decisions were made on.
  const all = [...new Map(entries.map((e) => [e.capturedId, e])).values()];
  inflight = all;
  sending = true;
  const byRun = new Map<string, Queued[]>();
  for (const e of all) {
    const target = e.runId ?? currentRun;
    if (target) byRun.set(target, [...(byRun.get(target) ?? []), e]);
  }
  const undelivered: Queued[] = all.filter((e) => !(e.runId ?? currentRun)); // no run to send to yet: wait for the next snapshot
  let failedHard = false;
  for (const [runId, list] of byRun) {
    for (let i = 0; i < list.length; i += 64) {
      const batch = list.slice(i, i + 64);
      if (failedHard) { undelivered.push(...batch); continue; }
      try {
        await withTimeout(patchMatchDecisions(roomId, { designId, runId, entries: batch.map(({ runId: _r, tries: _t, ...patch }) => patch) }));
      } catch (error) {
        const status = statusOf(error);
        if (status === 400 || status === 413) {
          console.warn('match decisions refused', status, batch.length);
          continue;
        }
        failedHard = true;
        if (status === 404) {
          // The run is gone (a new one replaced it): the next snapshot names the current run.
          undelivered.push(...batch.filter((e) => (e.tries ?? 0) < 3).map((e) => ({ ...e, runId: null, tries: (e.tries ?? 0) + 1 })));
        } else undelivered.push(...batch);
      }
    }
  }
  inflight = [];
  sending = false;
  if (undelivered.length > 0) {
    // Only the ones that are not newer decisions on the same object.
    const newer = new Set(queue.map((e) => e.capturedId));
    requeue(designId, undelivered.filter((e) => !newer.has(e.capturedId)));
  } else {
    retryDelay = RETRY_FIRST_MS;
    // The design may have been left while this was sent: its stored copy must not replay what was delivered.
    if (useMatchStore.getState().designId !== designId) persist(designId, load(designId).filter((e) => !all.some((a) => a.capturedId === e.capturedId && a.state === e.state)));
    else save();
    if (queue.length === 0) useMatchStore.setState({ decisionsUnsaved: false });
  }
  if (queue.length > 0 && !retryTimer && !timer && undelivered.length === 0) timer = setTimeout(() => void flush(), 400);
}

/** Tries again now ("Tekrar dene", `online`, the tab coming back, a snapshot): the pause is reset. */
export function retryDecisions(): void {
  if (queue.length === 0) return;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  retryDelay = RETRY_FIRST_MS;
  void flush();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', retryDecisions);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retryDecisions(); });
}

export const useMatchStore = create<MatchUiState>((set, get) => ({
  roomId: null,
  designId: null,
  ...empty,
  reset: (roomId, designId) => {
    // Decisions of the last 400 ms are sent before the state is forgotten (the sender reads the ids first); the ones that fail are kept for this design.
    if (queue.length > 0 && get().roomId) void flush();
    else save();
    queue = designId ? load(designId) : [];
    inflight = [];
    if (timer) clearTimeout(timer);
    if (retryTimer) clearTimeout(retryTimer);
    timer = null;
    retryTimer = null;
    retryDelay = RETRY_FIRST_MS;
    set({ roomId, designId, ...empty, decisionsUnsaved: queue.length > 0 });
    // Decisions a former session could not send: try once the run is known (the first snapshot), and soon in any case.
    if (queue.length > 0) scheduleRetry();
  },
  setSnapshot: (s) => {
    set((prev) => ({
      status: s.status,
      runId: s.runId,
      errorCode: s.errorCode ?? null,
      stale: s.stale,
      proposal: s.proposal,
      lastSurface: s.proposal ? s.proposal.surface : prev.lastSurface,
      // The server's state is the base; decisions written here but not yet sent stay on top.
      design: mergeLocal(prev.designId ? s.designs[prev.designId] : undefined, [...inflight, ...queue]),
    }));
    // A snapshot is a sign the server answers: undelivered decisions go again (on the current run when theirs is gone).
    if (queue.length > 0 && s.runId) retryDecisions();
  },
  setDisabled: () => set({ disabled: true }),
  setAuto: (auto) => set({ auto }),
  setNotice: (notice) => set({ notice }),
  dismissBanner: () => set({ bannerDismissed: true }),
  setGaveUp: (gaveUp) => set({ gaveUp }),
  setPickBusy: (pickBusy) => set({ pickBusy }),
  decide: (entries, forRun) => {
    if (entries.length === 0) return;
    const at = new Date().toISOString();
    set((prev) => ({
      design: {
        ...(prev.design ?? { entries: {} }),
        entries: {
          ...(prev.design?.entries ?? {}),
          ...Object.fromEntries(entries.map((e) => [e.capturedId, { state: e.state, ...(e.productId ? { productId: e.productId } : {}), ...(e.answer ? { answer: e.answer } : {}), at }])),
        },
      },
    }));
    const runId = forRun ?? get().runId;
    queue.push(...entries.map((e) => ({ ...e, runId })));
    save();
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flush(), 400);
  },
}));

function mergeLocal(server: MatchDesignDecisions | undefined, pending: readonly DecisionPatch[]): MatchDesignDecisions | undefined {
  if (pending.length === 0) return server;
  const at = new Date().toISOString();
  const base = server ?? { entries: {} };
  return { ...base, entries: { ...base.entries, ...Object.fromEntries(pending.map((e) => [e.capturedId, { state: e.state, ...(e.productId ? { productId: e.productId } : {}), ...(e.answer ? { answer: e.answer } : {}), at }])) } };
}

/** Tests only: forget a pending batch. */
export function resetMatchQueueForTests(): void {
  queue = [];
  inflight = [];
  sending = false;
  retryDelay = RETRY_FIRST_MS;
  if (timer) clearTimeout(timer);
  if (retryTimer) clearTimeout(retryTimer);
  timer = null;
  retryTimer = null;
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('keyif.match.pending.')) localStorage.removeItem(k); } catch { /* none */ }
  useMatchStore.setState({ decisionsUnsaved: false });
}
