import {
  AppWindow,
  ArrowLeftToLine,
  ArrowRightToLine,
  Ban,
  DoorClosed,
  DoorOpen,
  LogIn,
  LogOut,
  Paintbrush,
  Plus,
  Repeat2,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import { selectionToolbarVisible, shellLabel, type ShellSelection } from './shellSelection';
import { ToolbarButton } from './three/PlacedItemMesh';
import { allOpeningsOf, useOpeningsPersist } from './useOpeningsPersist';
import { resolveOpeningProduct } from './openings';
import { openingFitContext } from './newRoomDefaults';
import { effectiveStackSide, faceAction, faceButtonPressed, flipSideForFace, slideFaceChoice, slideProductSpec, slideSideBlocks, stackSideAction } from './slidingDoorUi';
import { focusEditorMenu } from './capturedAccessibility';
import { designZonesEditEnabled } from './designZones/designZonesGate';
import { ZonesToolbarButton } from './designZones/ZonesToolbarButton';
import { DESIGN_ID_PREFIX } from '@keyif/scene-schema';
import { designWallsEditEnabled } from './designWalls/designWallsGate';
import { WallZonesToolbarButton } from './designWalls/WallZonesToolbarButton';

/**
 * Task 58-C (S10): the floating toolbar of a selected door/window, wall, floor, ceiling (addendum D) or structure.
 * Same shell and hiding rules as the item toolbar (`selectionToolbarVisible`); its content is `ShellSelectionActions`.
 */
export function ShellSelectionToolbar() {
  const selection = useEditorStore((s) => s.selectedShell);
  const visible = useEditorStore(selectionToolbarVisible);
  const readOnly = useEditorStore((s) => s.readOnly);
  const { t } = useTranslation();
  if (!selection || !visible || readOnly) return null;
  return (
    <FloatingSelectionToolbar label={t('editor.shell.toolbar')}>
      <ShellSelectionActions selection={selection} />
    </FloatingSelectionToolbar>
  );
}

const sideOf = (swing: string) => (swing.endsWith('RIGHT') ? 'RIGHT' : 'LEFT');

/**
 * The actions of a selected shell element, without the floating frame, so the mobile bottom sheet (task 60) can mount
 * them too.
 */
export function ShellSelectionActions({ selection }: { selection: ShellSelection }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const openSheet = useEditorStore((s) => s.openSheet);
  const select = useEditorStore((s) => s.select);
  const label = shellLabel(t, room, selection);
  const deselect = (
    <ToolbarButton
      label={t('editor.shell.deselect')}
      onClick={() => {
        select(null);
        useEditorStore.getState().announceShell('editor.shell.deselected');
        // This toolbar (and the focused X) goes away: keep keyboard focus on a stable control.
        focusEditorMenu();
      }}
    >
      <X className="size-4" aria-hidden />
    </ToolbarButton>
  );
  return (
    <>
      <span className="px-2 text-[13px] font-semibold text-ink-800" data-testid="shell-selection-label">
        {label}
      </span>
      {selection.kind === 'opening' && <OpeningActions id={selection.id} />}
      {selection.kind === 'wall' && <WallActions index={selection.index} />}
      {selection.kind === 'floor' && (
        <>
          <ToolbarButton label={t('editor.shell.material')} onClick={() => openSheet('floor')}>
            <Paintbrush className="size-4" aria-hidden />
          </ToolbarButton>
          {designZonesEditEnabled() && <ZonesToolbarButton surface="FLOOR" />}
        </>
      )}
      {selection.kind === 'ceiling' && (
        // Addendum D / 60-F: one ceiling surface (areas and frame included), edited under the "Duvar ve tavan" sheet's
        // Tavan chip.
        <>
          <ToolbarButton label={t('editor.shell.material')} onClick={() => openSheet('wall', { target: selection })}>
            <Paintbrush className="size-4" aria-hidden />
          </ToolbarButton>
          {designZonesEditEnabled() && <ZonesToolbarButton surface="CEILING" />}
        </>
      )}
      {selection.kind === 'structure' && selection.id.startsWith(DESIGN_ID_PREFIX) && (
        // LV-8f: a structure the design layer made (a full-height lining, a new wall) is not in `room.structures` or `scene.structureFinishes`: the
        // material and settings sheets would edit nothing. It opens the wall panel instead (only where that editor exists).
        designWallsEditEnabled() && <WallZonesToolbarButton structureId={selection.id} />
      )}
      {selection.kind === 'structure' && !selection.id.startsWith(DESIGN_ID_PREFIX) && (
        <>
          <ToolbarButton label={t('editor.shell.material')} onClick={() => openSheet('wall', { target: selection })}>
            <Paintbrush className="size-4" aria-hidden />
          </ToolbarButton>
          <ToolbarButton label={t('editor.shell.settings')} onClick={() => openSheet('structures', { target: selection })}>
            <Settings2 className="size-4" aria-hidden />
          </ToolbarButton>
        </>
      )}
      {deselect}
    </>
  );
}

function WallActions({ index }: { index: number }) {
  const { t } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  // S7: a new door or window goes straight onto this wall as a draft, confirmed from its card.
  const add = (type: 'DOOR' | 'WINDOW') => {
    const store = useEditorStore.getState();
    const id = store.addOpeningDraft(index, type);
    store.openSheet('openings');
    useEditorStore.setState({ openingPickFailed: id === null ? 'noRoom' : false });
  };
  return (
    <>
      <ToolbarButton
        label={t('editor.shell.material')}
        onClick={() => openSheet('wall', { target: { kind: 'wall', index } })}
      >
        <Paintbrush className="size-4" aria-hidden />
      </ToolbarButton>
      {designWallsEditEnabled() && <WallZonesToolbarButton wallIndex={index} />}
      <ToolbarButton label={t('editor.shell.addDoor')} onClick={() => add('DOOR')}>
        <WithPlus>
          <DoorClosed className="size-4" aria-hidden />
        </WithPlus>
      </ToolbarButton>
      <ToolbarButton label={t('editor.shell.addWindow')} onClick={() => add('WINDOW')}>
        <WithPlus>
          <AppWindow className="size-4" aria-hidden />
        </WithPlus>
      </ToolbarButton>
    </>
  );
}

function OpeningActions({ id }: { id: string }) {
  const { t } = useTranslation();
  const opening = useEditorStore((s) => allOpeningsOf(s.room).find((o) => o.id === id));
  const open = useEditorStore((s) => Boolean(s.openDoors[id]));
  const toggleDoorOpen = useEditorStore((s) => s.toggleDoorOpen);
  const openSheet = useEditorStore((s) => s.openSheet);
  const askRemove = useEditorStore((s) => s.askRemoveOpening);
  const removing = useEditorStore((s) => s.openingRemoveRequest !== null || s.openingDeleteTarget !== null);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const { persist, pending } = useOpeningsPersist();
  if (!opening) return null;
  // CV2-16g1b-1b-UI: a door whose fitted product slides (has a slide mode) gets stack-side buttons instead of the hinge ones; every
  // other door (hinged, no product, a NULL-mode SLIDING product) keeps today's three.
  const slide = opening.type === 'DOOR' && scene ? slideProductSpec(resolveOpeningProduct(scene, opening, products)?.product) : null;
  const sideBlocks = slide && room ? slideSideBlocks(slide, opening, openingFitContext(room, opening)) : null;
  // CV2-16g1b-1c: a barn on an interior wall can hang on either face (OUTWARD_* = the other face); LEFT/RIGHT stays "seen from face 0".
  const faceChoice = slideFaceChoice(slide, opening);
  const faces = [
    { face: 0 as const, label: t('editor.slideFace.near'), icon: <LogIn className="size-4" aria-hidden /> },
    { face: 1 as const, label: t('editor.slideFace.far'), icon: <LogOut className="size-4" aria-hidden /> },
  ];
  const target = { kind: 'opening' as const, id };
  // One busy state: a swing save and a removal never run at the same time.
  const busy = pending || removing;
  const setSwing = (swing: typeof opening.swing) => {
    if (busy || swing === opening.swing) return;
    const all = allOpeningsOf(useEditorStore.getState().room);
    void persist(
      all.map((o) => (o.id === id ? { ...o, swing } : o)),
      (message) => useEditorStore.setState({ shellActionError: message }),
      // An unconfirmed draft opening elsewhere is never sent from here; it stays a local draft.
      { draft: 'keep' },
    );
  };
  const side = sideOf(opening.swing);
  const swings = [
    { key: 'inward', swing: `INWARD_${side}` as const, label: t('editor.shell.swingInward'), icon: <LogIn className="size-4" aria-hidden /> },
    { key: 'outward', swing: `OUTWARD_${side}` as const, label: t('editor.shell.swingOutward'), icon: <LogOut className="size-4" aria-hidden /> },
    { key: 'none', swing: 'NONE' as const, label: t('editor.shell.swingNone'), icon: <Ban className="size-4" aria-hidden /> },
  ];
  const sides = [
    { side: 'LEFT' as const, label: t('editor.slideSide.left'), icon: <ArrowLeftToLine className="size-4" aria-hidden /> },
    { side: 'RIGHT' as const, label: t('editor.slideSide.right'), icon: <ArrowRightToLine className="size-4" aria-hidden /> },
  ];
  return (
    <>
      {opening.type !== 'OPENING' && (
        <ToolbarButton
          label={t('editor.openingProducts.replace')}
          onClick={() => {
            useEditorStore.setState({ openingPickerFor: id });
            openSheet('openings', { target });
          }}
        >
          <Repeat2 className="size-4" aria-hidden />
        </ToolbarButton>
      )}
      {opening.type === 'DOOR' && (
        <>
          <div role="group" aria-label={t(slide ? 'editor.slideSide.title' : 'editor.doorSwing.title')} className="flex items-center gap-1">
            {slide &&
              sides.map((s) => {
                // The label is what a viewer at the face the leaf hangs on calls the side; on face 1 it is the stored opposite (display only).
                const stored = flipSideForFace(s.side, opening.swing, faceChoice);
                return (
                  <ToolbarButton
                    key={s.side}
                    label={s.label}
                    pressed={effectiveStackSide(opening.swing, slide) === stored}
                    unavailable={busy ? t('common.loading') : sideBlocks?.[stored] ? t('editor.openingNoStackSpace') : undefined}
                    onClick={() => {
                      // The side the door already stacks to (an OUTWARD one too: the engine reads it as the same side) is no action.
                      const swing = stackSideAction(opening.swing, stored, faceChoice);
                      if (swing && !sideBlocks?.[stored]) setSwing(swing);
                    }}
                  >
                    {s.icon}
                  </ToolbarButton>
                );
              })}
            {!slide && swings.map((s) => (
              <ToolbarButton
                key={s.key}
                label={s.label}
                pressed={opening.swing === s.swing}
                unavailable={busy ? t('common.loading') : undefined}
                onClick={() => setSwing(s.swing)}
              >
                {s.icon}
              </ToolbarButton>
            ))}
          </div>
          {slide && faceChoice && (
            <div role="group" aria-label={t('editor.slideFace.title')} className="flex items-center gap-1">
              {faces.map((f) => (
                <ToolbarButton
                  key={f.face}
                  label={f.label}
                  pressed={faceButtonPressed(opening.swing, f.face)}
                  unavailable={busy ? t('common.loading') : undefined}
                  onClick={() => {
                    const swing = faceAction(opening.swing, f.face, slide);
                    if (swing) setSwing(swing);
                  }}
                >
                  {f.icon}
                </ToolbarButton>
              ))}
            </div>
          )}
          {opening.swing !== 'NONE' && (
            // The label itself says what the press does (aç / kapat), so no aria-pressed on top of it.
            <ToolbarButton
              label={t(open ? 'editor.doorSwing.close' : 'editor.doorSwing.open')}
              onClick={() => toggleDoorOpen(id)}
            >
              {open ? <DoorOpen className="size-4" aria-hidden /> : <DoorClosed className="size-4" aria-hidden />}
            </ToolbarButton>
          )}
        </>
      )}
      <ToolbarButton label={t('editor.shell.settings')} onClick={() => openSheet('openings', { target })}>
        <Settings2 className="size-4" aria-hidden />
      </ToolbarButton>
      <ToolbarButton
        label={t('common.delete')}
        danger
        unavailable={busy ? t('common.loading') : undefined}
        onClick={() => {
          if (!busy) askRemove(id);
        }}
      >
        <Trash2 className="size-4" aria-hidden />
      </ToolbarButton>
    </>
  );
}

/** A small "+" on an icon, so "Kapı ekle" never looks like the door's own open/close state. */
function WithPlus({ children }: { children: React.ReactNode }) {
  return (
    <span className="relative flex">
      {children}
      <Plus
        className="absolute -bottom-1 -right-1.5 size-2.5 rounded-full bg-white text-ink-900"
        strokeWidth={3}
        aria-hidden
      />
    </span>
  );
}
