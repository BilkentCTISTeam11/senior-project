import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBakeStore } from './bake.store';

/**
 * S7-03 (Işık-3): Non-blocking progress HUD displayed while the client WebGPU lightmap bake runs,
 * showing current phase (preparing / day / night / uploading), elapsed seconds, progress bar, and a working Cancel button.
 */
export function BakeProgressHud() {
  const { t } = useTranslation();
  const phase = useBakeStore((s) => s.phase);
  const progress = useBakeStore((s) => s.progress);
  const startedAt = useBakeStore((s) => s.startedAt);
  const cancel = useBakeStore((s) => s.cancel);

  const active =
    phase === 'preparing' ||
    phase === 'baking-day' ||
    phase === 'baking-night' ||
    phase === 'uploading';

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !startedAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);

  if (!active) return null;
  const elapsedSec = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="bake-progress-hud"
      className="pointer-events-auto fixed bottom-4 left-1/2 z-40 w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 rounded-2xl border border-ink-200 bg-white/95 p-3 shadow-lg backdrop-blur"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-ink-900">{t('editor.bake.runningTitle')}</p>
          <p className="truncate text-xs text-ink-600">
            {t(`editor.bake.phase.${phase}`)} · {progress}% · {elapsedSec}s
          </p>
        </div>
        <button
          type="button"
          onClick={cancel}
          data-testid="bake-cancel-btn"
          className="min-h-9 shrink-0 rounded-lg border border-ink-300 bg-white px-3 text-xs font-medium text-ink-700 hover:bg-ink-50"
        >
          {t('editor.bake.cancel')}
        </button>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
        <div
          className="h-full rounded-full bg-amber-500 transition-[width] duration-200"
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}
