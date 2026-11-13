import { create } from 'zustand';
import { readChatResume, writeChatResume } from '../../assistant/chatResume';

export type AiPanelView = 'home' | 'chat' | 'proposal';
export type ChatPlacementIntent = { userId: string; designId: string } & (
  | { kind: 'place'; productIds: string[] }
  | { kind: 'rearrange'; note?: string; moveItemIds?: string[]; moveReferenceItemId?: string }
  | { kind: 'replace'; itemId: string; productId: string }
  | { kind: 'opening_product'; openingId: string; productId: string }
  | { kind: 'wall_finish'; walls: number[]; allWalls: boolean; paint: { source: 'product'; productId: string; key: string } | { source: 'library'; key: string } }
);
interface AiPanelState {
  view: AiPanelView;
  restoreView: (userId: string, designId: string) => boolean;
  rememberView: (userId: string, designId: string, open: boolean) => void;
  blockedPlacement: ChatPlacementIntent | null;
  setBlockedPlacement: (value: ChatPlacementIntent | null) => void;
  intent: { id: number; value: ChatPlacementIntent } | null;
  show: (view: AiPanelView) => void;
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
  view: 'home', intent: null, blockedPlacement: null,
  setBlockedPlacement: (blockedPlacement) => set({ blockedPlacement }),
  show: (view) => set({ view }),
  requestPlacement: (value) => set({ view: 'proposal', intent: { id: ++nextIntent, value } }),
  clearPlacement: (id) => set((state) => state.intent?.id === id ? { intent: null } : {}),
}));
