import { create } from 'zustand';

/**
 * LV-8i-1d: the small piece of editor state the Render action needs outside the render folder's lazy part: whether the render view is open
 * (the camera menu opens it, the editor shell mounts it) and whether the live canvas's frame loop is paused for a render (the Viewport turns
 * that into the Canvas `frameloop` prop, so a re-render of the canvas cannot silently restart the loop in the middle of a render).
 */
interface RenderUiState {
  open: boolean;
  liveLoopPaused: boolean;
  openRender(): void;
  closeRender(): void;
  setLiveLoopPaused(paused: boolean): void;
}

export const useRenderUi = create<RenderUiState>((set) => ({
  open: false,
  liveLoopPaused: false,
  openRender: () => set({ open: true }),
  closeRender: () => set({ open: false }),
  setLiveLoopPaused: (liveLoopPaused) => set({ liveLoopPaused }),
}));
