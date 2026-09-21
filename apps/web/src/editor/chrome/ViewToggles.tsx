import { Box, Grid2x2, PencilRuler } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { Fab } from './Fab';

/** Figma editor "ViewToggles" (bottom-left): 3D · 2D (top-down) · Plan. The active view is the dark circle. */
export function ViewToggles() {
  const { t } = useTranslation();
  const mode = useEditorStore((s) => s.cameraMode);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const is3d = mode === 'ORBIT' || mode === 'DOLLHOUSE' || mode === 'TOP_3D' || mode === 'ELEVATION';
  return (
    <div
      role="group"
      aria-label={t('editor.viewSection')}
      className="flex items-center gap-1.5 md:gap-3"
    >
      <Fab
        size="compact"
        label={t('editor.modes.orbit')}
        active={is3d}
        onClick={() => setCameraMode('ORBIT')}
      >
        <Box className="size-5" aria-hidden />
      </Fab>
      <Fab
        size="compact"
        label={t('editor.modes.topDown')}
        active={mode === 'TOP_DOWN'}
        onClick={() => setCameraMode('TOP_DOWN')}
      >
        <Grid2x2 className="size-5" aria-hidden />
      </Fab>
      <Fab
        size="compact"
        label={t('editor.plan')}
        active={mode === 'FLOOR_PLAN'}
        onClick={() => setCameraMode('FLOOR_PLAN')}
      >
        <PencilRuler className="size-5" aria-hidden />
      </Fab>
    </div>
  );
}
