import { Aperture, Loader2, X } from 'lucide-react';
import { type ComponentType, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { showToast } from '../../components/ui/Toast';
import { FloatPill } from '../chrome/Fab';
import { useRenderUi } from './renderUi.store';

/**
 * LV-8i-1d: the editor's two entry points to Render, both mounted only behind a literal `import.meta.env.VITE_RENDER === 'true'` at the call
 * site (so a build without the flag drops them, and with them the lazy view and the tracer chunk behind it).
 * - `RenderHost`: mounts the full-screen view when it is open. The view itself (and, behind it, the tracer) are lazy chunks. While the chunk
 *   loads a small closable placeholder stands in; if it cannot be loaded (a stale deploy, offline) Render closes with a one-line notice.
 *   Unmounting the editor closes Render, so the open state never outlives the screen that shows it.
 * - `RenderWalkButton`: the walkthrough's bottom-row button (the walkthrough is the view from inside the room, where Render works).
 */
type ViewComponent = ComponentType<{ onClose: () => void }>;

const close = () => useRenderUi.getState().closeRender();

export function RenderHost() {
  const { t } = useTranslation();
  const open = useRenderUi((s) => s.open);
  const [View, setView] = useState<ViewComponent | null>(null);
  // The view is its own chunk: fetched the first time Render is opened, kept afterwards.
  useEffect(() => {
    // The ternary on the literal flag is what lets a build without VITE_RENDER drop the view's chunk, the tracer chunk and the denoiser
    // weights entirely (the bundler resolves the dead branch before it follows the `import()`; a plain `import()` would pull them in).
    const load = import.meta.env.VITE_RENDER === 'true' ? () => import('./RenderView').then((module) => module.RenderView) : null;
    if (!open || View || !load) return;
    let alive = true;
    load().then(
      (component) => {
        if (alive) setView(() => component);
      },
      () => {
        if (!alive) return;
        close();
        showToast(t('render.openFailed'));
      },
    );
    return () => {
      alive = false;
    };
  }, [open, View, t]);
  // The open state must not survive the editor that shows it (shortcuts stay dead while it is true).
  useEffect(() => close, []);
  // Escape closes the placeholder as it closes the view.
  const waiting = open && !View;
  useEffect(() => {
    if (!waiting) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close();
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [waiting]);
  if (!open) return null;
  if (!View)
    return (
      <div role="dialog" aria-modal="true" aria-label={t('render.title')} data-testid="render-loading" className="fixed inset-0 z-50 flex flex-col bg-ink-950 text-ink-50">
        <div className="flex items-center justify-between px-4 py-3">
          <h2 className="text-base font-semibold">{t('render.title')}</h2>
          <button type="button" onClick={close} className="flex h-9 items-center gap-2 rounded-xl px-3 text-sm font-semibold hover:bg-ink-900">
            <X className="size-4" aria-hidden />
            {t('render.close')}
          </button>
        </div>
        <p className="flex flex-1 items-center justify-center gap-2 text-sm" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {t('render.loadingView')}
        </p>
      </div>
    );
  return <View onClose={close} />;
}

export function RenderWalkButton() {
  const { t } = useTranslation();
  return (
    <FloatPill tone="dark" onClick={() => useRenderUi.getState().openRender()} className="pointer-events-auto ml-2 h-12 md:h-14 md:px-6" data-testid="render-walk-button">
      <Aperture className="size-4" aria-hidden />
      {t('render.button')}
    </FloatPill>
  );
}
