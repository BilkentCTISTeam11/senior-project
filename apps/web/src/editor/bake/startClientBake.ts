import type { TFunction } from 'i18next';
import { isEmbedded } from '../../embed/host';
import { checkRenderCapability, getGpu, isPhoneLike, type RenderCapability } from '../render/gpuCapability';
import { currentRenderSource } from '../render/renderSource';
import { useEditorStore } from '../editor.store';
import { useBakeStore } from './bake.store';

/**
 * S7-04: Single deduplicated capability detector shared by `BakeSection`, `BakeStaleBanner`, and `bakeSession`.
 */
export function detectClientBakeCapability(): Promise<RenderCapability> {
  const matches = (query: string) =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const touch = isPhoneLike({
    coarse: matches('(pointer: coarse)'),
    anyFine: matches('(any-pointer: fine)'),
    shortSide: typeof screen === 'undefined' ? Number.POSITIVE_INFINITY : Math.min(screen.width, screen.height),
  });
  return checkRenderCapability({ touch, embedded: isEmbedded(), gpu: getGpu() });
}

/** S7-06f: API error codes for a rejected lightmap file → i18n keys. */
const BAKE_UPLOAD_ERROR_KEYS: Record<string, string> = {
  BAKE_FILE_NOT_WEBP: 'editor.bake.uploadNotWebp',
  BAKE_FILE_UNREADABLE: 'editor.bake.uploadUnreadable',
  BAKE_FILE_DIMENSIONS: 'editor.bake.uploadDimensions',
  BAKE_FILE_INVALID: 'editor.bake.uploadTooLarge',
};

/**
 * Shared client-bake launcher used by both `BakeSection` ("Işığı pişir") and `BakeStaleBanner` ("Yeniden pişir").
 */
export async function triggerClientBake(t: TFunction, maxResolution?: number): Promise<void> {
  const editor = useEditorStore.getState();
  const bakeState = useBakeStore.getState();
  const running =
    bakeState.phase === 'preparing' ||
    bakeState.phase === 'baking-day' ||
    bakeState.phase === 'baking-night' ||
    bakeState.phase === 'uploading';

  if (!editor.designId || !editor.room || !editor.scene || editor.readOnly || running) return;

  const source = currentRenderSource();
  if (!source) {
    useBakeStore.getState().fail(t('editor.bake.sceneNotReady'));
    return;
  }

  const controller = new AbortController();
  useBakeStore.getState().start(controller);

  try {
    const { runClientBake } = await import('./bakeSession');
    const result = await runClientBake({
      designId: editor.designId,
      designVersion: editor.version,
      room: editor.room,
      scene: editor.scene,
      products: editor.products,
      liveScene: source.scene,
      maxResolution: maxResolution ?? bakeState.limits.maxResolution,
      signal: controller.signal,
      onProgress: (p, pct) => {
        if (!controller.signal.aborted) {
          useBakeStore.getState().setProgress(p, pct);
        }
      },
    });
    if (!controller.signal.aborted) {
      useBakeStore.getState().finish(result.bake, result.nightDarkNotice, result.blobs);
    }
  } catch (err) {
    if (controller.signal.aborted || (err as Error)?.name === 'AbortError') return;
    // S7-06a: the bake refuses up front when the browser cannot write WebP (the only format the upload accepts).
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'BAKE_WEBP_UNSUPPORTED') {
      useBakeStore.getState().fail(t('editor.bake.webpUnsupported'));
      return;
    }
    // S7-06f: the API names the cause of a rejected lightmap file.
    const uploadMessage = typeof code === 'string' ? BAKE_UPLOAD_ERROR_KEYS[code] : undefined;
    if (uploadMessage) {
      const details = (err as { details?: { width?: number; height?: number; maxDimension?: number } }).details;
      useBakeStore.getState().fail(t(uploadMessage, { width: details?.width, height: details?.height, max: details?.maxDimension }));
      return;
    }
    useBakeStore.getState().fail(err instanceof Error ? err.message : t('common.error'));
  }
}
