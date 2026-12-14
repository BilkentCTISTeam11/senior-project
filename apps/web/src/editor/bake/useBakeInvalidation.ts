import { useEffect } from 'react';
import { canonicalBakePayload } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { bakeSignatureOfPayload } from './bake.api';
import { useBakeStore } from './bake.store';

const DRAG_DEBOUNCE_MS = 150;

/**
 * S7-04 (Işık-4, Architect A4): Imperatively subscribes to `useEditorStore` (zero React re-renders
 * during drags) to keep `useBakeStore.currentSignature` and `activeBake` synchronized with `(room, scene)`.
 *
 * - Debounces 150 ms while `dragging || Boolean(runDrag)`.
 * - Computes immediately (0 ms) on initial load, committed edits, undo, and redo.
 * - Monotonic `seq` guard prevents stale async SHA-256 resolutions from overwriting newer state.
 * - S7-07d (review should-fix 2): a committed edit whose canonical payload (synchronous) differs from the last one requested holds the
 *   lamp-glow gate closed (`holdSignature`) until its signature resolves: a lamp switched on in a baked room never glows for the frames
 *   before the bake goes stale. `setCurrentSignature` reopens it when the applied bake still matches.
 */
export function useBakeInvalidation(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let seq = 0;
    let timer: number | null = null;
    let lastRoom: RoomDocument | null = null;
    let lastScene: SceneDocument | null = null;
    let lastPayload: string | null = null;

    const computeNow = (room: RoomDocument, scene: SceneDocument, payload = canonicalBakePayload(room, scene)) => {
      const mySeq = ++seq;
      lastPayload = payload;
      void bakeSignatureOfPayload(payload)
        .then((sig) => {
          if (active && mySeq === seq) {
            useBakeStore.getState().setCurrentSignature(sig);
          }
        })
        .catch(() => {
          /* ignore crypto errors in restricted contexts; the glow hold must not outlive them */
          if (active && mySeq === seq) useBakeStore.getState().releaseSignature();
        });
    };

    const schedule = (room: RoomDocument | null, scene: SceneDocument | null, transient: boolean) => {
      if (!room || !scene) return;
      if (room === lastRoom && scene === lastScene) return;
      lastRoom = room;
      lastScene = scene;

      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (transient) {
        timer = window.setTimeout(() => {
          timer = null;
          if (active) computeNow(room, scene);
        }, DRAG_DEBOUNCE_MS);
      } else {
        const payload = canonicalBakePayload(room, scene);
        if (payload !== lastPayload) useBakeStore.getState().holdSignature();
        computeNow(room, scene, payload);
      }
    };

    const initial = useEditorStore.getState();
    schedule(initial.room, initial.scene, false);

    const unsubscribe = useEditorStore.subscribe((state) => {
      const transient = state.dragging || Boolean(state.runDrag);
      schedule(state.room, state.scene, transient);
    });

    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
      unsubscribe();
    };
  }, [enabled]);
}
