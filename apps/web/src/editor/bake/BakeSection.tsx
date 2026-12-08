import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sparkles } from 'lucide-react';
import { isEmbedded } from '../../embed/host';
import { useMe } from '../../auth/auth.api';
import { Button } from '../../components/ui/Button';
import { checkRenderCapability, getGpu, isPhoneLike, type RenderCapability } from '../render/gpuCapability';
import { currentRenderSource } from '../render/renderSource';
import { useEditorStore } from '../editor.store';
import { useBakeStore } from './bake.store';

function detectClientBakeCapability(): Promise<RenderCapability> {
  const matches = (query: string) =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const touch = isPhoneLike({
    coarse: matches('(pointer: coarse)'),
    anyFine: matches('(any-pointer: fine)'),
    shortSide: typeof screen === 'undefined' ? Number.POSITIVE_INFINITY : Math.min(screen.width, screen.height),
  });
  return checkRenderCapability({ touch, embedded: isEmbedded(), gpu: getGpu() });
}

/**
 * S7-03 (Işık-3): Lighting sheet section for triggering a client-side WebGPU lightmap bake.
 * - Desktop with WebGPU: shows "Işığı pişir" button, status, and last bake info.
 * - Phone / embedded mobile WebView: shows a clear notice that baking happens on desktop and syncs to phone.
 * - Desktop without WebGPU: shows a WebGPU-required notice.
 */
export function BakeSection() {
  const { t } = useTranslation();
  const me = useMe();
  const designId = useEditorStore((s) => s.designId);
  const version = useEditorStore((s) => s.version);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const readOnly = useEditorStore((s) => s.readOnly);

  const phase = useBakeStore((s) => s.phase);
  const error = useBakeStore((s) => s.error);
  const nightDarkNotice = useBakeStore((s) => s.nightDarkNotice);
  const latestBake = useBakeStore((s) => s.latestBake);
  const limits = useBakeStore((s) => s.limits);

  const [capability, setCapability] = useState<RenderCapability | null>(null);

  useEffect(() => {
    let active = true;
    void detectClientBakeCapability().then((cap) => {
      if (active) setCapability(cap);
    });
    return () => {
      active = false;
    };
  }, []);

  const running =
    phase === 'preparing' ||
    phase === 'baking-day' ||
    phase === 'baking-night' ||
    phase === 'uploading';

  const maxResolution = me.data?.entitlements?.bakeMaxResolution ?? limits.maxResolution;

  const handleBake = async () => {
    if (!designId || !room || !scene || readOnly || running) return;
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
        designId,
        designVersion: version,
        room,
        scene,
        products,
        liveScene: source.scene,
        maxResolution,
        signal: controller.signal,
        onProgress: (p, pct) => {
          if (!controller.signal.aborted) {
            useBakeStore.getState().setProgress(p, pct);
          }
        },
      });
      if (!controller.signal.aborted) {
        useBakeStore.getState().finish(result.bake, result.nightDarkNotice);
      }
    } catch (err) {
      if (controller.signal.aborted || (err as Error)?.name === 'AbortError') return;
      useBakeStore.getState().fail(err instanceof Error ? err.message : t('common.error'));
    }
  };

  return (
    <section
      data-testid="bake-section"
      className="mt-5 rounded-xl border border-ink-200 bg-ink-50 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="size-4 text-amber-600" aria-hidden />
          <h3 className="text-sm font-semibold text-ink-900">{t('editor.bake.title')}</h3>
        </div>
        {latestBake && (
          <span className="text-[11px] text-ink-500">
            {latestBake.resolution} px
          </span>
        )}
      </div>

      <p className="mt-1 text-xs text-ink-600">{t('editor.bake.description')}</p>

      {capability && !capability.ok && capability.reason === 'PHONE' && (
        <p data-testid="bake-phone-note" className="mt-3 rounded-lg bg-white p-2.5 text-xs text-ink-700 ring-1 ring-ink-200">
          {t('editor.bake.phoneNote')}
        </p>
      )}

      {capability && !capability.ok && capability.reason !== 'PHONE' && (
        <p data-testid="bake-no-webgpu-note" className="mt-3 rounded-lg bg-white p-2.5 text-xs text-ink-700 ring-1 ring-ink-200">
          {t('editor.bake.noWebGpuNote')}
        </p>
      )}

      {capability?.ok && (
        <div className="mt-3">
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="bake-start-btn"
            disabled={running || readOnly || !designId}
            onClick={() => void handleBake()}
            className="w-full"
          >
            {running ? t('editor.bake.runningButton') : t('editor.bake.button')}
          </Button>
        </div>
      )}

      {nightDarkNotice && phase === 'done' && (
        <p data-testid="bake-night-dark-note" className="mt-2 text-xs text-amber-700">
          {t('editor.bake.nightDarkNotice')}
        </p>
      )}

      {phase === 'cancelled' && (
        <p data-testid="bake-cancelled-note" className="mt-2 text-xs text-ink-500">
          {t('editor.bake.cancelled')}
        </p>
      )}

      {phase === 'error' && error && (
        <p data-testid="bake-error-note" className="mt-2 text-xs text-rose-600">
          {error}
        </p>
      )}

      {latestBake && phase !== 'error' && (
        <p data-testid="bake-latest-info" className="mt-2 text-[11px] text-ink-500">
          {t('editor.bake.lastBaked', {
            resolution: latestBake.resolution,
          })}
        </p>
      )}
    </section>
  );
}
