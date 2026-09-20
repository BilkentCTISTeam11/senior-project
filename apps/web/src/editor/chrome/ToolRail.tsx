import {
  BrickWall,
  DoorOpen,
  Flower2,
  House,
  LayoutGrid,
  Lightbulb,
  type LucideIcon,
  Paintbrush,
  Plus,
  Ruler,
  SlidersHorizontal,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type Sheet, useEditorStore } from '../editor.store';
import { DropdownMenu, MenuItem, MenuSeparator } from './DropdownMenu';
import { Fab } from './Fab';
import { ZoomButtons } from './ZoomButtons';

type Tool = Exclude<Sheet, null | 'variant' | 'cost' | 'room' | 'catalog'>;

const TOOLS: { key: Tool; Icon: LucideIcon; labelKey: string }[] = [
  { key: 'floor', Icon: LayoutGrid, labelKey: 'editor.floor' },
  { key: 'wall', Icon: BrickWall, labelKey: 'editor.wall' },
  { key: 'openings', Icon: DoorOpen, labelKey: 'editor.openings' },
  { key: 'lighting', Icon: Lightbulb, labelKey: 'editor.lighting' },
  { key: 'decor', Icon: Flower2, labelKey: 'editor.decor' },
];

/**
 * Right edge of the editor: one "Özelleştir" dropdown that groups the home view and the room /
 * decoration tools, and the always-visible "Ürün ekle" button (the primary action stays one tap
 * away). A tool opens its panel to the left of these controls; choosing it again closes the panel.
 */
export function ToolRail() {
  const { t } = useTranslation();
  const sheet = useEditorStore((s) => s.sheet);
  const mode = useEditorStore((s) => s.cameraMode);
  const openSheet = useEditorStore((s) => s.openSheet);
  const select = useEditorStore((s) => s.select);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const requestCamera = useEditorStore((s) => s.requestCamera);
  const showMeasurements = useEditorStore((s) => s.showMeasurements);
  const toggleMeasurements = useEditorStore((s) => s.toggleMeasurements);
  const canPlace = mode !== 'FLOOR_PLAN';
  const catalogOpen = sheet === 'catalog';

  const home = () => {
    openSheet(null);
    select(null);
    setCameraMode('ORBIT');
    requestCamera('reset');
  };

  return (
    <div
      role="group"
      aria-label={t('editor.tools')}
      className="absolute right-3 top-[76px] z-10 flex flex-col items-end gap-3 md:right-8 md:top-[104px] md:gap-4"
    >
      <DropdownMenu
        label={t('editor.customization')}
        icon={<SlidersHorizontal className="size-5" aria-hidden />}
        tone="dark"
        panelClassName="right-0 top-full mt-2"
      >
        {(close) => (
          <>
            <MenuItem
              icon={<House className="size-4 text-ink-500" aria-hidden />}
              onClick={() => {
                home();
                close();
              }}
            >
              {t('editor.home')}
            </MenuItem>
            <MenuSeparator />
            {TOOLS.map(({ key, Icon, labelKey }) => (
              <MenuItem
                key={key}
                icon={<Icon className="size-4 text-ink-500" aria-hidden />}
                active={sheet === key}
                disabled={!canPlace && key === 'decor'}
                onClick={() => {
                  openSheet(sheet === key ? null : key);
                  close();
                }}
              >
                {t(labelKey)}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem
              icon={<Paintbrush className="size-4 text-ink-500" aria-hidden />}
              active={sheet === 'room'}
              onClick={() => {
                openSheet(sheet === 'room' ? null : 'room');
                close();
              }}
            >
              {t('editor.customizeRoom')}
            </MenuItem>
            <MenuItem
              icon={<Ruler className="size-4 text-ink-500" aria-hidden />}
              toggled={showMeasurements}
              onClick={() => {
                toggleMeasurements();
                close();
              }}
            >
              {t('editor.measurements')}
            </MenuItem>
          </>
        )}
      </DropdownMenu>
      <Fab
        tone="dark"
        label={t('editor.addProduct')}
        active={catalogOpen}
        disabled={!canPlace}
        className={catalogOpen ? 'bg-emerald-500 hover:bg-emerald-500' : undefined}
        onClick={() => openSheet(catalogOpen ? null : 'catalog')}
      >
        <Plus className="size-5" aria-hidden />
      </Fab>
      <ZoomButtons />
    </div>
  );
}
