import { Camera, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type CameraMode, useEditorStore } from '../editor.store';
import { DropdownMenu, MenuItem } from './DropdownMenu';
import { Fab } from './Fab';
import { useRenderUi } from '../render/renderUi.store';

/** Every camera view, in the order the menu lists them. */
const VIEWS: { mode: CameraMode; labelKey: string }[] = [
  { mode: 'ORBIT', labelKey: 'editor.modes.orbit' },
  { mode: 'TOP_3D', labelKey: 'editor.modes.top3d' },
  { mode: 'DOLLHOUSE', labelKey: 'editor.modes.dollhouse' },
  { mode: 'ELEVATION', labelKey: 'editor.modes.elevation' },
  { mode: 'TOP_DOWN', labelKey: 'editor.modes.topDown' },
  { mode: 'FLOOR_PLAN', labelKey: 'editor.plan' },
];

/**
 * "Kamera" dropdown, the first button of the bottom-left row: the one place to choose a view — the
 * walkthrough first, then 3D, 3D top-down, dollhouse, elevation, 2D top-down and plan — with the
 * current one checked. Choosing the view that is already current pulls the camera back to that
 * view's starting position (so "3D üstten" always returns to the spot above the room's middle).
 * Opens upwards from the button's left edge. Resetting the view is its own button
 * ({@link ResetViewButton}).
 */
export function CameraMenu() {
  const { t } = useTranslation();
  const mode = useEditorStore((s) => s.cameraMode);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const requestCamera = useEditorStore((s) => s.requestCamera);
  const enterWalkthrough = useEditorStore((s) => s.enterWalkthrough);

  return (
    <DropdownMenu
      label={t('editor.camera')}
      icon={<Camera className="size-5" aria-hidden />}
      panelClassName="bottom-full left-0 mb-2 w-56"
    >
      {(close) => (
        <>
          <MenuItem
            checked={mode === 'WALKTHROUGH'}
            onClick={() => {
              enterWalkthrough();
              close();
            }}
          >
            {t('editor.walkthrough.enter')}
          </MenuItem>
          {VIEWS.map(({ mode: view, labelKey }) => (
            <MenuItem
              key={view}
              checked={mode === view}
              onClick={() => {
                if (mode === view) requestCamera('reset');
                else setCameraMode(view);
                close();
              }}
            >
              {t(labelKey)}
            </MenuItem>
          ))}
          {/* LV-8i: Render (flag VITE_RENDER); refused with a plain text unless the camera is inside the room. */}
          {import.meta.env.VITE_RENDER === 'true' && (
            <MenuItem
              onClick={() => {
                useRenderUi.getState().openRender();
                close();
              }}
            >
              {t('render.button')}
            </MenuItem>
          )}
        </>
      )}
    </DropdownMenu>
  );
}

/** Puts the camera (or the plan zoom) of the current view back to its starting framing. */
export function ResetViewButton() {
  const { t } = useTranslation();
  const requestCamera = useEditorStore((s) => s.requestCamera);
  return (
    <Fab label={t('editor.resetView')} onClick={() => requestCamera('reset')}>
      <RotateCcw className="size-5" aria-hidden />
    </Fab>
  );
}
