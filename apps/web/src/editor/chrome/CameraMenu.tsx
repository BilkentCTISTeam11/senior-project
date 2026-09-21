import { Camera, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type CameraMode, useEditorStore } from '../editor.store';
import { DropdownMenu, MenuItem, MenuSeparator } from './DropdownMenu';

const EXTRA_VIEWS: { mode: CameraMode; labelKey: string }[] = [
  { mode: 'DOLLHOUSE', labelKey: 'editor.modes.dollhouse' },
  { mode: 'TOP_3D', labelKey: 'editor.modes.top3d' },
  { mode: 'ELEVATION', labelKey: 'editor.modes.elevation' },
];

/**
 * "Kamera" dropdown next to the bottom-left view toggles (3D · 2D · Plan): the camera actions that
 * used to live in the hamburger menu — reset view and the secondary views (dollhouse, elevation).
 * Opens upwards; right-aligned and narrow so it stays on screen on a 390 px phone.
 */
export function CameraMenu() {
  const { t } = useTranslation();
  const mode = useEditorStore((s) => s.cameraMode);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const requestCamera = useEditorStore((s) => s.requestCamera);

  return (
    <DropdownMenu
      label={t('editor.camera')}
      icon={<Camera className="size-5" aria-hidden />}
      size="compact"
      panelClassName="bottom-full right-0 mb-2 w-48"
    >
      {(close) => (
        <>
          <MenuItem
            icon={<RotateCcw className="size-4 text-ink-500" aria-hidden />}
            onClick={() => {
              requestCamera('reset');
              close();
            }}
          >
            {t('editor.resetView')}
          </MenuItem>
          <MenuSeparator />
          {EXTRA_VIEWS.map(({ mode: view, labelKey }) => (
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
