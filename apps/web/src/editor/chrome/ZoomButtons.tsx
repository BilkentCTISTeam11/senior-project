import { ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { FLOAT_SHADOW } from './Fab';

// Each half is a circle inside the pill, so the hover fill and the focus ring are round and stay
// inside the pill's rounded clip.
const HALF =
  'flex size-12 items-center justify-center rounded-full text-ink-950 transition-colors hover:bg-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-500 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-transparent md:size-14';

/**
 * Zoom in / out for whichever view is showing (3D camera or the 2D plan), as one pill with two
 * halves. At the limit a half is `aria-disabled` rather than `disabled`, so a keyboard user who just
 * pressed it keeps focus. The magnifier icons keep it apart from the "+" (add product) above it.
 */
export function ZoomButtons() {
  const { t } = useTranslation();
  const atLimit = useEditorStore((s) => s.zoomAtLimit);
  const requestCamera = useEditorStore((s) => s.requestCamera);
  return (
    <div
      role="group"
      aria-label={t('editor.zoom')}
      className={cn('flex flex-col overflow-hidden rounded-full bg-ink-50', FLOAT_SHADOW)}
    >
      <button
        type="button"
        aria-label={t('editor.zoomIn')}
        title={t('editor.zoomIn')}
        aria-disabled={atLimit.in}
        className={HALF}
        onClick={() => {
          if (!atLimit.in) requestCamera('zoomIn');
        }}
      >
        <ZoomIn className="size-5" aria-hidden />
      </button>
      <div className="mx-3 border-t border-ink-200" aria-hidden />
      <button
        type="button"
        aria-label={t('editor.zoomOut')}
        title={t('editor.zoomOut')}
        aria-disabled={atLimit.out}
        className={HALF}
        onClick={() => {
          if (!atLimit.out) requestCamera('zoomOut');
        }}
      >
        <ZoomOut className="size-5" aria-hidden />
      </button>
    </div>
  );
}
