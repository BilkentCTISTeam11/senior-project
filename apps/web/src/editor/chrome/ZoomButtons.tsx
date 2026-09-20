import { ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { Fab } from './Fab';

/**
 * Zoom in / out for whichever view is showing (3D camera or the 2D plan). At the limit a button is
 * `aria-disabled` rather than `disabled`, so a keyboard user who just pressed it keeps focus.
 */
export function ZoomButtons() {
  const { t } = useTranslation();
  const atLimit = useEditorStore((s) => s.zoomAtLimit);
  const requestCamera = useEditorStore((s) => s.requestCamera);
  return (
    <div role="group" aria-label={t('editor.zoom')} className="flex flex-col gap-3 md:gap-4">
      <Fab
        label={t('editor.zoomIn')}
        aria-disabled={atLimit.in}
        onClick={() => {
          if (!atLimit.in) requestCamera('zoomIn');
        }}
      >
        <ZoomIn className="size-5" aria-hidden />
      </Fab>
      <Fab
        label={t('editor.zoomOut')}
        aria-disabled={atLimit.out}
        onClick={() => {
          if (!atLimit.out) requestCamera('zoomOut');
        }}
      >
        <ZoomOut className="size-5" aria-hidden />
      </Fab>
    </div>
  );
}
