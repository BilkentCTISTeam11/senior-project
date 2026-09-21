import { Camera, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type CameraMode, useEditorStore } from '../editor.store';
import { DropdownMenu, MenuItem } from './DropdownMenu';
import { Fab } from './Fab';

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
 * "Kamera" dropdown, the first button of the bottom-left row: the one place to choose a view — 3D,
 * 3D top-down, dollhouse, elevation, 2D top-down, plan — with the current one checked. Opens upwards
 * from the button's left edge. Resetting the view is its own button ({@link ResetViewButton}).
 */
export function CameraMenu() {
  const { t } = useTranslation();
  const mode = useEditorStore((s) => s.cameraMode);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);

  return (
    <DropdownMenu
      label={t('editor.camera')}
      icon={<Camera className="size-5" aria-hidden />}
      panelClassName="bottom-full left-0 mb-2 w-56"
    >
      {(close) => (
        <>
          {VIEWS.map(({ mode: view, labelKey }) => (
            <MenuItem
              key={view}
              checked={mode === view}
              onClick={() => {
                setCameraMode(view);
                close();
              }}
            >
              {t(labelKey)}
            </MenuItem>
          ))}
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
