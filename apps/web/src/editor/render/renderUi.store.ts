import { create } from 'zustand';

/**
 * LV-8i-1d: the small piece of editor state the Render action needs outside the render folder's lazy part: whether the render view is open
 * (the camera menu opens it, the editor shell mounts it) and whether the live canvas's frame loop is paused for a render (the Viewport turns
 * that into the Canvas `frameloop` prop, so a re-render of the canvas cannot silently restart the loop in the middle of a render).
 */
interface RenderUiState {
  /**
   * PRO-V1-7b D19: the GPU was lost since this page was opened. What was made on it before may be wrong, so no batch starts any more; only a
   * reload clears it. In the store and not in a component, because the canvas that sees the loss may be gone by then.
   */
  gpuLost: boolean;
  /** PRO-V1-7b: cameras and pictures of a batch that leaving the page would lose (`LeaveGuard` asks). */
  batchPending: number;
  markGpuLost(): void;
  setBatchPending(count: number): void;
  open: boolean;
  liveLoopPaused: boolean;
  openRender(): void;
  closeRender(): void;
  setLiveLoopPaused(paused: boolean): void;
}

export const useRenderUi = create<RenderUiState>((set) => ({
  open: false,
  gpuLost: false,
  batchPending: 0,
  markGpuLost: () => set({ gpuLost: true }),
  setBatchPending: (batchPending) => set({ batchPending }),
  liveLoopPaused: false,
  openRender: () => set({ open: true }),
  closeRender: () => set({ open: false }),
  setLiveLoopPaused: (liveLoopPaused) => set({ liveLoopPaused }),
}));
