import {
  BrickWall,
  PencilRuler,
  Columns3,
  DoorOpen,
  LayoutGrid,
  Lightbulb,
  type LucideIcon,
  Paintbrush,
  Plus,
  PlugZap,
  Ruler,
  SlidersHorizontal,
} from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Sheet, useEditorStore } from '../editor.store';
import { type MeasurementKind } from '../measure';
import { hubEnabled } from '../customDesignTypes';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { LowLightDot, useLowLight } from '../defaultSpotsUi';
import { DropdownMenu, MenuItem, MenuSeparator } from './DropdownMenu';
import { Fab } from './Fab';
import { useAiPanelStore } from '../ai-panel/ai-panel.store';
import { ZoomButtons } from './ZoomButtons';
import { MascotAvatar } from '../../assistant/Mascot';

type Tool = Exclude<Sheet, null | 'variant' | 'cost' | 'room' | 'catalog' | 'ai' | 'customDesign' | 'electrical'>;

const TOOLS: { key: Tool; Icon: LucideIcon; labelKey: string }[] = [
  { key: 'floor', Icon: LayoutGrid, labelKey: 'editor.floor' },
  { key: 'wall', Icon: BrickWall, labelKey: 'editor.wallsAndCeiling' },
  { key: 'openings', Icon: DoorOpen, labelKey: 'editor.openings' },
  { key: 'structures', Icon: Columns3, labelKey: 'editor.structures.title' },
  { key: 'lighting', Icon: Lightbulb, labelKey: 'editor.lighting' },
];

const MEASUREMENT_OPTIONS: { kind: MeasurementKind; labelKey: string }[] = [
  { kind: 'room', labelKey: 'editor.measurementsRoom' },
  { kind: 'dimensions', labelKey: 'editor.measurementsDimensions' },
  { kind: 'spacing', labelKey: 'editor.measurementsSpacing' },
  { kind: 'person', labelKey: 'editor.measurementsPerson' },
];

/**
 * "Ölçüleri göster": opens a group of independent choices right below it (room, product
 * dimensions, product spacing, and the HUMAN-01 165 cm human figure). Choosing one keeps the menu open so several can be switched in a row;
 * the group's open state resets with the menu.
 */
function MeasurementsMenu() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const groupId = useId();
  const measurements = useEditorStore((s) => s.measurements);
  const toggleMeasurement = useEditorStore((s) => s.toggleMeasurement);
  return (
    <>
      <MenuItem
        icon={<Ruler className="size-4 text-ink-500" aria-hidden />}
        expanded={open}
        controls={groupId}
        onClick={() => setOpen((o) => !o)}
      >
        {t('editor.measurements')}
      </MenuItem>
      {open && (
        <div
          id={groupId}
          role="group"
          aria-label={t('editor.measurements')}
          className="ml-5 border-l border-ink-200 pl-1"
        >
          {MEASUREMENT_OPTIONS.map(({ kind, labelKey }) => (
            <MenuItem
              key={kind}
              toggled={measurements[kind]}
              onClick={() => toggleMeasurement(kind)}
            >
              {t(labelKey)}
            </MenuItem>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Right edge of the editor: one "Özelleştir" dropdown that groups the room tools, and
 * the always-visible "Ürün ekle" button (the primary action stays one tap away). Both buttons are
 * light and turn dark while pressed / open. A tool opens its panel to the left of these controls;
 * choosing a room tool again closes its panel; catalog shortcuts start a fresh branch. From md up
 * the panel floats over the same area as the menu, so
 * the rail sits above it (z-30 over the panel's z-20): with a panel open, the menu stays clickable.
 */
export function ToolRail() {
  const { t } = useTranslation();
  const sheet = useEditorStore((s) => s.sheet);
  const mode = useEditorStore((s) => s.cameraMode);
  const openSheet = useEditorStore((s) => s.openSheet);
  const openCatalog = useEditorStore((s) => s.openCatalog);
  const setSheetSnap = useEditorStore((s) => s.setSheetSnap);
  const wide = useMediaQuery('(min-width: 768px)');
  const canPlace = mode !== 'FLOOR_PLAN';
  const kitchenEnabled = useEditorStore((s) => s.customFurnitureEnabled && !s.readOnly);
  const electricalEnabled = useEditorStore((s) => s.electricalPlanEnabled && !s.readOnly);
  // CV3-09h: with a storage flag on the entry opens the "Özel tasarım" hub; with only the kitchen flag it opens the kitchen sheet as before.
  const hub = useEditorStore((s) => hubEnabled({ customFurniture: s.customFurnitureEnabled, customStorage: s.customStorageEnabled }));
  // The dot is visual only; the trigger is described by the same state for screen readers (its name stays "Özelleştir").
  const { low } = useLowLight();
  const lowLightId = useId();
  const catalogOpen = sheet === 'catalog';
  const aiPhase = useEditorStore((s) => s.aiPhase);

  // Phone footprint: 48 px buttons at right-3. Full-width banners keep `--tool-rail-clearance` (styles.css) clear of it.
  return (
    <div
      role="group"
      aria-label={t('editor.tools')}
      className="absolute right-3 top-[76px] z-10 flex flex-col items-end gap-3 md:right-8 md:top-[104px] md:z-30 md:gap-4"
    >
      <DropdownMenu
        label={t('editor.customization')}
        icon={
          <span className="relative inline-flex">
            <SlidersHorizontal className="size-5" aria-hidden />
            {/* CV2-16c2 §2.6: the Lighting tool sits in this menu, so its low-light dot shows on the trigger too. */}
            <LowLightDot className="absolute -right-1 -top-1" />
          </span>
        }
        panelClassName="right-0 top-full mt-2"
        // S2: on a phone the rail (z-10) sits under an open sheet (z-20); its menu must not open beneath a half/full one.
        onOpen={() => {
          if (!wide && sheet !== null) setSheetSnap('small');
        }}
        describedBy={low ? lowLightId : undefined}
      >
        {(close) => (
          <>
            {TOOLS.map(({ key, Icon, labelKey }) => (
              <MenuItem
                key={key}
                icon={<Icon className="size-4 text-ink-500" aria-hidden />}
                active={sheet === key}
                onClick={() => {
                  openSheet(sheet === key ? null : key);
                  close();
                }}
              >
                {t(labelKey)}
                {key === 'lighting' && <LowLightDot className="ml-2 align-middle" />}
              </MenuItem>
            ))}
            {kitchenEnabled && (
              // CV3-05a OD1: the Mutfak tool (flag on and editable only).
              <MenuItem
                icon={<PencilRuler className="size-4 text-ink-500" aria-hidden />}
                active={sheet === 'kitchen' || sheet === 'customDesign'}
                onClick={() => {
                  if (hub) openSheet(sheet === 'customDesign' ? null : 'customDesign');
                  else openSheet(sheet === 'kitchen' ? null : 'kitchen');
                  close();
                }}
              >
                {t('editor.kitchen.entry')}
              </MenuItem>
            )}
            {electricalEnabled && (
              <MenuItem
                icon={<PlugZap className="size-4 text-ink-500" aria-hidden />}
                active={sheet === 'electrical'}
                onClick={() => {
                  openSheet(sheet === 'electrical' ? null : 'electrical');
                  close();
                }}
              >
                {t('editor.electrical.title')}
              </MenuItem>
            )}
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
            <MeasurementsMenu />
          </>
        )}
      </DropdownMenu>
      {low && (
        <span id={lowLightId} className="sr-only">
          {t('editor.lowLightAnnounce')}
        </span>
      )}
      <Fab
        label={t('editor.aiPanel.title')}
        active={sheet === 'ai'}
        data-testid="ai-fab"
        // The assistant keeps the light surface of the other rail buttons in every state so the mascot stays legible;
        // a brand-green ring marks it (thin when closed, full when the panel is open) instead of the dark active fill.
        className={`relative bg-ink-50 text-ink-950 hover:bg-white ${sheet === 'ai' ? 'ring-[3px] ring-[#2F5D46]' : 'ring-[1.5px] ring-[#2F5D46]/35'}`}
        onClick={() => {
          if (sheet === 'ai') openSheet(null);
          else { openSheet('ai'); useAiPanelStore.getState().show('home'); }
        }}
      >
        <MascotAvatar size={32} />
        {aiPhase !== 'idle' && (
          <span
            aria-hidden
            data-testid="ai-fab-dot"
            className={`absolute right-1 top-1 size-3 rounded-full bg-emerald-500 ring-2 ring-ink-50 ${aiPhase === 'pending' ? 'animate-pulse' : ''}`}
          />
        )}
      </Fab>
      <Fab
        label={t('editor.addProduct')}
        active={catalogOpen}
        disabled={!canPlace}
        onClick={() => openCatalog()}
      >
        <Plus className="size-5" aria-hidden />
      </Fab>
      {/* The rail is taller with the AI button: on short (landscape) viewports it would overlap the bottom row. */}
      <div className="[@media(max-height:479px)]:hidden">
        <ZoomButtons />
      </div>
    </div>
  );
}
