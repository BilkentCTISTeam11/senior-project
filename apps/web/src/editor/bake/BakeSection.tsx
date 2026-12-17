import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sparkles } from 'lucide-react';
import { useMe } from '../../auth/auth.api';
import { Button } from '../../components/ui/Button';
import type { RenderCapability } from '../render/gpuCapability';
import { useEditorStore } from '../editor.store';
import { bakeFreshnessOf, useBakeStore } from './bake.store';
import { detectClientBakeCapability, triggerClientBake } from './startClientBake';

/**
 * S7-03 (Işık-3) + S7-04 (Işık-4): Lighting sheet section for triggering a client-side WebGPU
 * lightmap bake and displaying bake freshness (fresh / stale) or desktop-only phone notice.
 */
export function BakeSection() {
  const { t } = useTranslation();
  const me = useMe();
  const designId = useEditorStore((s) => s.designId);
  const readOnly = useEditorStore((s) => s.readOnly);

  const phase = useBakeStore((s) => s.phase);
  const error = useBakeStore((s) => s.error);
  const manifest = useBakeStore((s) => s.activeBake?.manifest);
  const iesFallbacks = manifest?.version === 2 ? manifest.iesFallbacks ?? 0 : 0;
  const rings = manifest?.version === 2 ? manifest.estimatedBulbLayouts ?? 0 : 0;
  const nightDarkNotice = useBakeStore((s) => s.nightDarkNotice);
  const latestBake = useBakeStore((s) => s.latestBake);
  const activeBake = useBakeStore((s) => s.activeBake);
  const freshness = useBakeStore((s) => bakeFreshnessOf(s));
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

  const displayedBake = activeBake ?? latestBake;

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
        {freshness === 'fresh' && (
          <span
            data-testid="bake-fresh-badge"
            className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800"
          >
            {t('editor.bake.freshBadge')}
          </span>
        )}
        {freshness === 'stale' && (
          <span
            data-testid="bake-stale-badge"
            className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900"
          >
            {t('editor.bake.staleLabel')}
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
            onClick={() => void triggerClientBake(t, maxResolution)}
            className="w-full"
          >
            {running
              ? t('editor.bake.runningButton')
              : freshness === 'stale'
                ? t('editor.bake.rebakeAction')
                : t('editor.bake.button')}
          </Button>
        </div>
      )}

      {rings > 0 && (
        <p data-testid="bake-ring-note" className="mt-2 text-xs text-amber-700">
          {t('editor.lightRingCount', { count: rings })}
        </p>
      )}

      {iesFallbacks > 0 && (
        <p data-testid="bake-ies-note" className="mt-2 text-xs text-amber-700">
          {t('editor.bake.iesFallback', { count: iesFallbacks })}
        </p>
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

      {displayedBake && phase !== 'error' && (
        <p data-testid="bake-latest-info" className="mt-2 text-[11px] text-ink-500">
          {t('editor.bake.lastBaked', {
            resolution: displayedBake.resolution,
          })}
        </p>
      )}
    </section>
  );
}
