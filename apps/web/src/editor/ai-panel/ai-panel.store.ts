import { create } from 'zustand';
import type { SceneDocument } from '@keyif/scene-schema';
import { readChatResume, writeChatResume } from '../../assistant/chatResume';
import type { MoveFact } from '../ai/intentOutcome';
import type { CanonicalClause, PlanProposalWire } from '../ai/ai.types';
import type { PlanView } from '../ai/planView';

export type AiPanelView = 'home' | 'chat' | 'proposal';
/** `cardId` is the id of the chat message that holds the card (one card per message); wall-paint, opening, place and rearrange results are keyed by it so a later identical card starts pending. */
export type ChatPlacementIntent = { userId: string; designId: string; cardId?: string } & (
  | { kind: 'place'; productIds: string[]; note?: string }
  | { kind: 'rearrange'; designVersion?: number; arrangeVariant?: 'different'; productIds?: string[]; note?: string; moveItemIds?: string[]; moveReferenceItemId?: string; moveReferenceItemIds?: [string, string]; seatingIntent?: 'tv' | 'conversation'; destinationHint?: { kind: string; referenceId?: string; direction?: string; frame?: string; amount?: string; distanceM?: number }; canonicalDestination?: CanonicalClause[]; userRequest?: string; extraConstraints?: string[]; keepItemIds?: string[]; /** S2.3: a coordinated multi-action plan (untrusted; sent as `plan`). */ planProposal?: PlanProposalWire }
  | { kind: 'replace'; itemId: string; productId: string }
  | { kind: 'opening_product'; openingId: string; productId: string }
  | { kind: 'remove'; itemIds: string[] }
  /** RD-1: a whole-room design request (the brief was built by the server); answered like the "Odayı tasarla" form, in review. */
  | { kind: 'room_design'; designVersion?: number; brief: string; style?: string; budgetMaxTry?: number }
  | { kind: 'wall_finish'; walls: number[]; allWalls: boolean; paint: { source: 'product'; productId: string; key: string } | { source: 'library'; key: string } }
);
/** Where a direct-apply card (replace, remove) stands. `before`/`after` are the scenes either side of the one undo step, so Undo is offered only while nothing else was edited. */
export type ReplaceOutcome =
  | { status: 'applying' }
  /** `note` / `moves` (S1.2): what the move achieved, told under the result ('reduced': less than asked; 'done': a satisfied move). */
  | { status: 'applied'; itemId: string; before: SceneDocument | null; after: SceneDocument | null; note?: 'reduced' | 'done'; moves?: MoveFact[]; /** S2.3: the plan's requested and measured actions. */ plan?: PlanView }
  /** S1.2 partial result: the proposal is shown as a preview in the room and waits for Approve (one undo step) or Reject (nothing changes). */
  | { status: 'preview'; moves: MoveFact[]; plan?: PlanView }
  /** FIX-01 R4: the request already held (the item is where it was asked to be); nothing moved and nothing failed. */
  | { status: 'unchanged' }
  | { status: 'failed'; reason: string; plan?: PlanView };
export const replaceKey = (designId: string, itemId: string, productId: string) => `${designId}:${itemId}:${productId}`;
/** The result key of a remove card: the design and the (sorted) ids it removes, so two cards for the same items share one result. */
export const removeKey = (designId: string, itemIds: readonly string[]) => `remove:${designId}:${[...itemIds].sort().join(',')}`;
/** Result key of a wall-paint, opening, place or rearrange card instance (its chat message id): a later card with the same content is a new card and starts pending. */
export const cardKey = (cardId: string) => `card:${cardId}`;
/** Content keys of the same cards, used only when an intent carries no card id (one result per distinct change in a design). */
export const wallFinishKey = (designId: string, allWalls: boolean, walls: readonly number[], paintKey: string, productId?: string) =>
  `wall:${designId}:${allWalls ? 'all' : [...walls].sort((a, b) => a - b).join(',')}:${paintKey}:${productId ?? ''}`;
export const openingKey = (designId: string, openingId: string, productId: string) => `opening:${designId}:${openingId}:${productId}`;
export const placeKey = (designId: string, productIds: readonly string[]) => `place:${designId}:${[...productIds].sort().join(',')}`;
export const roomDesignKey = (designId: string, brief: string) => `room:${designId}:${brief}`;
export const rearrangeKey = (designId: string, note?: string, moveItemIds?: readonly string[]) => `rearrange:${designId}:${note ?? ''}:${[...(moveItemIds ?? [])].sort().join(',')}`;
/** The result key of any intent (the editor reports its outcome under it; the card reads it). */
export const intentKey = (intent: ChatPlacementIntent): string => {
  if (intent.cardId && intent.kind !== 'replace' && intent.kind !== 'remove') return cardKey(intent.cardId);
  switch (intent.kind) {
    case 'replace': return replaceKey(intent.designId, intent.itemId, intent.productId);
    case 'remove': return removeKey(intent.designId, intent.itemIds);
    case 'opening_product': return openingKey(intent.designId, intent.openingId, intent.productId);
    case 'wall_finish': return wallFinishKey(intent.designId, intent.allWalls, intent.walls, intent.paint.key, intent.paint.source === 'product' ? intent.paint.productId : undefined);
    case 'place': return placeKey(intent.designId, intent.productIds);
    case 'rearrange': return rearrangeKey(intent.designId, intent.note, intent.moveItemIds);
    case 'room_design': return roomDesignKey(intent.designId, intent.brief);
  }
};
/** Only these intents need the proposal form (the AI proposal and review); the others are applied straight in the editor and leave the panel view alone. */
export const needsProposalView = (intent: ChatPlacementIntent) => intent.kind === 'place' || intent.kind === 'rearrange';
interface AiPanelState {
  /** Session-only results of replace and remove cards, by `replaceKey` / `removeKey`; never persisted. */
  replaceOutcomes: Record<string, ReplaceOutcome>;
  setReplaceOutcome: (key: string, outcome: ReplaceOutcome | null) => void;
  clearApplying: () => void;
  view: AiPanelView;
  restoreView: (userId: string, designId: string) => boolean;
  rememberView: (userId: string, designId: string, open: boolean) => void;
  blockedPlacement: ChatPlacementIntent | null;
  /** True while a confirmed place / rearrange card has its proposal prepared in the background: the panel shows no proposal strip then, the card shows the progress. */
  inlinePlacement: boolean;
  setInlinePlacement: (inline: boolean) => void;
  setBlockedPlacement: (value: ChatPlacementIntent | null) => void;
  /** S1.2: the user's Approve / Reject of a partial preview (by the card's result key); the editor hook consumes it once. */
  decision: { id: number; key: string; accept: boolean } | null;
  decidePartial: (key: string, accept: boolean) => void;
  clearDecision: (id: number) => void;
  intent: { id: number; value: ChatPlacementIntent } | null;
  show: (view: AiPanelView) => void;
  /** S1-UX (R35-G4): id of the "nothing changed" system note shown at the end of the chat thread after a proposal was discarded; null = none. */
  discardNote: number | null;
  /** The proposal was discarded: a panel that was showing the proposal returns to the same chat thread, which then carries the note. */
  afterDiscard: () => void;
  clearDiscardNote: () => void;
  requestPlacement: (value: ChatPlacementIntent) => void;
  clearPlacement: (id: number) => void;
}
let nextIntent = 0;
/** Navigation and confirmed intents only. Only navigation pointers persist; never chat history, photos or model calls. */
export const useAiPanelStore = create<AiPanelState>((set, get) => ({
  restoreView: (userId, designId) => {
    const saved = readChatResume(userId, designId).panel;
    set({ view: saved?.view ?? 'home' });
    return saved?.open ?? false;
  },
  rememberView: (userId, designId, open) => writeChatResume(userId, designId, { panel: { open, view: get().view === 'chat' ? 'chat' : 'home' } }),
  decision: null,
  decidePartial: (key, accept) => set({ decision: { id: ++nextIntent, key, accept } }),
  clearDecision: (id) => set((state) => state.decision?.id === id ? { decision: null } : {}),
  view: 'home', intent: null, blockedPlacement: null, inlinePlacement: false, replaceOutcomes: {},
  setReplaceOutcome: (key, outcome) => set((state) => {
    const { [key]: _old, ...rest } = state.replaceOutcomes;
    return { replaceOutcomes: outcome ? { ...rest, [key]: outcome } : rest };
  }),
  clearApplying: () => set((state) => ({ replaceOutcomes: Object.fromEntries(Object.entries(state.replaceOutcomes).filter(([, outcome]) => outcome.status !== 'applying')) })),
  setBlockedPlacement: (blockedPlacement) => set({ blockedPlacement }),
  setInlinePlacement: (inlinePlacement) => set({ inlinePlacement }),
  show: (view) => set({ view }),
  discardNote: null,
  afterDiscard: () => set((state) => {
    // The home view has no thread to annotate; only the chat view (or the proposal view that returns to it) gets the note.
    const view = state.view === 'proposal' ? 'chat' : state.view;
    return view === 'chat' ? { view, discardNote: ++nextIntent } : { view };
  }),
  clearDiscardNote: () => set({ discardNote: null }),
  // A confirmed card never switches the panel: place and rearrange are applied from the card (see `useChatPlacement`); only a proposal that needs a decision shows the proposal view.
  requestPlacement: (value) => set({ intent: { id: ++nextIntent, value } }),
  clearPlacement: (id) => set((state) => state.intent?.id === id ? { intent: null } : {}),
}));
