import { create } from 'zustand';
import type { MatchSnapshot, DecisionPatch } from './match.api';
import { patchMatchDecisions } from './match.api';
import type { MatchDesignDecisions, MatchProposal } from './matchTypes';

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
  /** Records review decisions: local state at once, the PATCH after 400 ms (batched, one quiet retry). */
  decide: (entries: DecisionPatch[], runId?: string | null) => void;
}

const empty = { pickBusy: false, disabled: false, status: 'NONE' as const, runId: null, stale: false, proposal: null, lastSurface: null, design: undefined, auto: null, notice: null, bannerDismissed: false, gaveUp: false };
/** A decision remembers the run the sheet showed when it was made: a pick that changes the room starts a new run before the batch is sent. */
type Queued = DecisionPatch & { runId: string | null };
let queue: Queued[] = [];
/** The batch being sent: it stays part of the local state until the PATCH resolves (a snapshot in that window must not flicker it back). */
let inflight: Queued[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush(retry = true): Promise<void> {
  const { roomId, designId, runId: currentRun } = useMatchStore.getState();
  const entries = queue;
  queue = [];
  timer = null;
  if (!roomId || !designId || entries.length === 0) return;
  try {
    // Last write per object wins inside one batch; each batch goes to the run its decisions were made on.
    const byId = new Map(entries.map((e) => [e.capturedId, e]));
    const all = [...byId.values()];
    inflight = all;
    const byRun = new Map<string, DecisionPatch[]>();
    for (const { runId, ...patch } of all) {
      const target = runId ?? currentRun;
      if (target) byRun.set(target, [...(byRun.get(target) ?? []), patch]);
    }
    for (const [runId, patches] of byRun) {
      for (let i = 0; i < patches.length; i += 64) await patchMatchDecisions(roomId, { designId, runId, entries: patches.slice(i, i + 64) });
    }
    inflight = [];
  } catch (error) {
    inflight = [];
    // A refusal (4xx) will not change on a retry; offline or a server error: the local state wins for the session, one quiet retry.
    const refused = typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode: unknown }).statusCode === 'number' && (error as { statusCode: number }).statusCode < 500;
    if (retry && !refused) {
      queue = [...entries, ...queue];
      timer = setTimeout(() => void flush(false), 4000);
    }
  }
}

export const useMatchStore = create<MatchUiState>((set, get) => ({
  roomId: null,
  designId: null,
  ...empty,
  reset: (roomId, designId) => {
    // Decisions of the last 400 ms are sent before the state is forgotten (the sender reads the ids first).
    if (queue.length > 0 && get().roomId) void flush(false);
    queue = [];
    inflight = [];
    if (timer) clearTimeout(timer);
    timer = null;
    set({ roomId, designId, ...empty });
  },
  setSnapshot: (s) =>
    set((prev) => ({
      status: s.status,
      runId: s.runId,
      stale: s.stale,
      proposal: s.proposal,
      lastSurface: s.proposal ? s.proposal.surface : prev.lastSurface,
      // The server's state is the base; decisions written here but not yet sent stay on top.
      design: mergeLocal(prev.designId ? s.designs[prev.designId] : undefined, [...inflight, ...queue]),
    })),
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
  if (timer) clearTimeout(timer);
  timer = null;
}
