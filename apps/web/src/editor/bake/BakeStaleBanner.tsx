import { useTranslation } from 'react-i18next';
import { Sparkles } from 'lucide-react';
import { useMe } from '../../auth/auth.api';
import { useEditorStore } from '../editor.store';
import { bakeFreshnessOf, useBakeStore } from './bake.store';
import { detectClientBakeCapability, triggerClientBake } from './startClientBake';

/**
 * S7-04 (Işık-4): Floating banner shown when the design has a baked lightmap that no longer matches
 * the live scene signature ("Işık güncel değil · Yeniden pişir").
 * Automatically disappears when the user undoes back to a cached signature or starts re-baking.
 */
export function BakeStaleBanner() {
  const { t } = useTranslation();
  const me = useMe();
  const phase = useBakeStore((s) => s.phase);
  const freshness = useBakeStore((s) => bakeFreshnessOf(s));
  const limits = useBakeStore((s) => s.limits);

  const running =
    phase === 'preparing' ||
    phase === 'baking-day' ||
    phase === 'baking-night' ||
    phase === 'uploading';

  if (freshness !== 'stale' || running) return null;

  const maxResolution = me.data?.entitlements?.bakeMaxResolution ?? limits.maxResolution;

  const handleRebake = async () => {
    const cap = await detectClientBakeCapability();
    if (cap.ok) {
      await triggerClientBake(t, maxResolution);
    } else {
      useEditorStore.getState().openSheet('lighting');
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="bake-stale-banner"
      className="pointer-events-none absolute inset-x-3 top-20 z-20 flex justify-center md:top-8"
    >
      <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-amber-300 bg-amber-50/95 px-3.5 py-1.5 text-xs font-medium text-amber-950 shadow-md backdrop-blur">
        <Sparkles className="size-3.5 shrink-0 text-amber-600" aria-hidden />
        <span>{t('editor.bake.staleLabel')}</span>
        <span aria-hidden className="text-amber-400">·</span>
        <button
          type="button"
          data-testid="bake-rebake-btn"
          onClick={() => void handleRebake()}
          className="font-semibold text-amber-900 underline decoration-amber-500 underline-offset-2 hover:text-amber-950"
        >
          {t('editor.bake.rebakeAction')}
        </button>
      </div>
    </div>
  );
}
