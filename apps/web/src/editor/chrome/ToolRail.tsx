import {
  BrickWall,
  DoorOpen,
  Flower2,
  House,
  LayoutGrid,
  Lightbulb,
  type LucideIcon,
  Plus,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { type Sheet, useEditorStore } from '../editor.store';
import { Fab, FLOAT_SHADOW } from './Fab';

type Tool = Exclude<Sheet, null | 'variant' | 'cost' | 'room'>;

const TOOLS: { key: Tool; Icon: LucideIcon; labelKey: string }[] = [
  { key: 'floor', Icon: LayoutGrid, labelKey: 'editor.floor' },
  { key: 'wall', Icon: BrickWall, labelKey: 'editor.wall' },
  { key: 'openings', Icon: DoorOpen, labelKey: 'editor.openings' },
  { key: 'lighting', Icon: Lightbulb, labelKey: 'editor.lighting' },
  { key: 'decor', Icon: Flower2, labelKey: 'editor.decor' },
  // Catalog last: the most-used tool sits closest to the thumb / bottom controls.
  { key: 'catalog', Icon: Plus, labelKey: 'editor.addProduct' },
];

/**
 * Figma editor "ToolRail" (screens 10–13): home button + six tools on the right edge. The pill
 * scrolls on short viewports so the last tools never fall behind the bottom controls.
 * A tool opens its panel to the left of the rail; pressing it again closes the panel.
 */
export function ToolRail() {
  const { t } = useTranslation();
  const sheet = useEditorStore((s) => s.sheet);
  const mode = useEditorStore((s) => s.cameraMode);
  const openSheet = useEditorStore((s) => s.openSheet);
  const select = useEditorStore((s) => s.select);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const requestCamera = useEditorStore((s) => s.requestCamera);
  const canPlace = mode !== 'FLOOR_PLAN';

  const home = () => {
    openSheet(null);
    select(null);
    setCameraMode('ORBIT');
    requestCamera('reset');
  };

  return (
    <div
      role="toolbar"
      aria-label={t('editor.tools')}
      aria-orientation="vertical"
      className="absolute right-3 top-[76px] z-10 flex flex-col items-center gap-3 md:right-8 md:top-[104px] md:gap-4"
    >
      <Fab tone="dark" label={t('editor.home')} onClick={home}>
        <House className="size-5" aria-hidden />
      </Fab>
      <div
        className={cn(
          'flex max-h-[calc(100dvh-240px)] flex-col gap-0.5 overflow-y-auto rounded-[28px] bg-ink-950 px-1.5 py-2 [scrollbar-width:none] md:gap-1 md:py-2.5',
          FLOAT_SHADOW,
        )}
      >
        {TOOLS.map(({ key, Icon, labelKey }) => {
          const active = sheet === key;
          const disabled = !canPlace && (key === 'catalog' || key === 'decor');
          return (
            <button
              key={key}
              type="button"
              aria-label={t(labelKey)}
              title={t(labelKey)}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => openSheet(active ? null : key)}
              className={cn(
                'flex size-10 items-center justify-center rounded-full text-ink-50 transition-colors disabled:cursor-not-allowed disabled:opacity-40 md:size-11',
                active ? 'bg-emerald-500' : 'hover:bg-ink-700',
              )}
            >
              <Icon className="size-[18px]" aria-hidden />
            </button>
          );
        })}
      </div>
    </div>
  );
}
