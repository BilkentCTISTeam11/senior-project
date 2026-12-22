import { editorBakePayload } from '../render/lightingInputs';
import { getOpeningGlass } from '../three/glazedOpenings';
import { useSkylightStatus } from '../three/skylight/skylightStatus';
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

  if (editor.aiPreview) {
    useBakeStore.getState().fail(t('editor.bake.previewActive'));
    return;
  }
  const source = currentRenderSource();
  if (!source) {
    useBakeStore.getState().fail(t('editor.bake.sceneNotReady'));
    return;
  }

  const controller = new AbortController();
  const payload = editorBakePayload(editor.room, editor.scene, editor.products);
  const glazing = getOpeningGlass();
  const cutFailed = useSkylightStatus.getState().cutFailed;
  const ownsBake = () => !controller.signal.aborted && useBakeStore.getState().controller === controller;
  const isCurrent = () => {
    const now = useEditorStore.getState();
    if (!ownsBake() || now.aiPreview || now.readOnly || !now.room || !now.scene || now.designId !== editor.designId ||
        currentRenderSource()?.scene !== source.scene) return false;
    // An autosave can advance the design version without changing the traced scene.
    const same = now.room === editor.room && now.scene === editor.scene && now.products === editor.products &&
      now.openDoors === editor.openDoors && now.draftOpeningId === editor.draftOpeningId &&
      now.ceilingExposure === editor.ceilingExposure && useSkylightStatus.getState().cutFailed === cutFailed &&
      getOpeningGlass() === glazing;
    return same || editorBakePayload(now.room, now.scene, now.products) === payload;
  };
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
      isCurrent,
      currentVersion: () => useEditorStore.getState().version,
      onProgress: (p, pct) => {
        if (ownsBake()) {
          useBakeStore.getState().setProgress(p, pct);
        }
      },
    });
    if (ownsBake()) {
      useBakeStore.getState().finish(result.bake, result.nightDarkNotice, result.blobs);
    }
  } catch (err) {
    if (!ownsBake()) return;
    if ((err as Error)?.name === 'AbortError') {
      useBakeStore.getState().cancel();
      return;
    }
    // S7-06a: the bake refuses up front when the browser cannot write WebP (the only format the upload accepts).
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'BAKE_GPU_ERROR' || code === 'BAKE_MODEL_LOADING') {
      useBakeStore.getState().fail(t(code === 'BAKE_GPU_ERROR' ? 'editor.bake.gpuError' : 'editor.bake.modelLoading'));
      return;
    }
    if (code === 'BAKE_MODEL_FAILED') {
      useBakeStore.getState().fail(t('editor.bake.fixtureUnavailable'));
      return;
    }
    if (code === 'BAKE_SCENE_CHANGED') {
      useBakeStore.getState().fail(t('editor.bake.sceneChanged'));
      return;
    }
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
