import { type ReactNode, useCallback, useMemo, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Moon, Sun, Trash2 } from 'lucide-react';
import {
  BASEBOARD_THICKNESS_MAX,
  BASEBOARD_THICKNESS_MIN,
  DAY_PRESET,
  DEFAULT_BASEBOARD_THICKNESS,
  fixtureOn,
  isDefaultSpot,
  lightSpecOf,
  NIGHT_PRESET,
  type OpeningFitContext,
  openingHoleOf,
  WALL_THICKNESS,
  resolveExterior,
  renderExterior,
  renderLights,
  railMount,
  openingTakesCurtainRail,
  railOverOpening,
  type SlideSide,
  designOf,
  effectiveRoom,
  validateOpeningResize,
  wallsOf,
} from '@keyif/scene-engine';
import { kindAllowed, type MaterialRef, type RoomOpening } from '@keyif/scene-schema';
import {
  type AnyOpening,
  inInteriorWall,
  openingPickErrorText,
  type OpeningProductPatch,
  useApplyOpeningProduct,
  useOpeningsPersist,
} from '../useOpeningsPersist';
import { clearOpeningRefusal, movedOpening, openingProblem, openingProblemKey, openingResize3dEnabled, useOpeningMove } from '../openingMove';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { type RoomView } from '../../rooms/rooms.api';
import { type EditorProduct } from '../editor.api';
import { type SlideProductSpec } from '../three/slidingProduct';
import { effectiveStackSide, faceAction, faceButtonPressed, flipSideForFace, slideFaceChoice, slideProductSpec, slideSideBlocks, stackSideAction } from '../slidingDoorUi';
import { Alert } from '../../components/ui/Alert';
import { LengthUnitSwitch } from '../../components/ui/LengthUnitSwitch';
import { mmInputEnabled, useLengthUnit } from '../../lib/lengthUnit';
import { OpeningSizeFields } from './OpeningSizeFields';
import { Button } from '../../components/ui/Button';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { CurtainLayerControls } from './CurtainLayerControls';
import { Field } from '../../components/ui/Field';
import { cn } from '../../lib/cn';
import { cctLabelKey } from '../lightOptics';
import { FixtureProfileControls, RowCaption } from './SpotLightControls';
import { BakeSection } from '../bake/BakeSection';
import { fixtureDimsOf } from '../three/fixtureLights';
import { useBakeStore } from '../bake/bake.store';
import { LightingInspection } from './LightingInspection';
import { BuiltInLedControls, CapturedLightsControls, DefaultSpotsControls, LowLightBanner } from '../defaultSpotsUi';
import { LightLinesSection } from '../lightLines/LightLinesSection';
import { SHOW_BUILTIN_FINISHES } from '../builtinFinishes';
import { hasFittableCandidate, OpeningProductPicker, useOpeningCandidates } from './OpeningProductPicker';
import { RailCmField } from './RailCmField';
import {
  CEILING_MATERIALS,
  FLOOR_MATERIALS,
  groupedWallMaterials,
  type MaterialDef,
  type MaterialGroup,
  resolveCeilingKey,
  wallMaterialsInGroup,
} from '../materials';
import {
  BASEBOARD_HEIGHT_MAX,
  BASEBOARD_HEIGHT_MIN,
  curtainsOnRail,
  selectSelectedItem,
  useEditorStore,
  structureTargetId,
} from '../editor.store';
import { openingDraftOf, showOpeningDraft } from '../replaceRoom';
import { structureSurfaceRef } from '../surfaceProducts';
import { availableVariants, hasFamily } from '../variants';
import { FamilyOptionsSection } from './FamilyOptionsSection';
import { MemberFinishSheet } from './MemberFinishSheet';
import { useGroupAccess } from '../useGroupAccess';
import {
  DOOR_STYLES,
  OPENING_COLORS,
  resolveOpeningFinish,
  resolveOpeningProduct,
  WINDOW_STYLES,
} from '../openings';
import { DimensionsTab } from './DimensionsTab';
import { DesignedOpeningCards } from '../designWallOpenings/DesignedOpeningCards';
import { StructuresTab } from './StructuresTab';
import { SurfacePicker } from './SurfaceCatalog';
import { SheetScrollBoxContext, useLibraryScrollMemory, useSheetScrollBox } from './useCatalogScrollMemory';
import { readSurfaceNav, type SurfaceMemoryKey, surfaceLibraryScrollKey, writeSurfaceNav } from '../catalogMemory';
import { Sheet } from './Sheet';
import { cachedSurfacePreview, surfacePreviewUrl } from '../three/surfaceTextures';

export type RoomTab = 'room' | 'floor' | 'wall' | 'openings' | 'structures' | 'lighting';
/** Panel title per tool: the rail already names the tool, so the panel repeats just that name. */
const ROOM_TAB_LABEL: Record<RoomTab, string> = {
  // 60-F Q2: the room sheet holds dimensions and the baseboard, titled like its menu item.
  room: 'editor.customizeRoom',
  floor: 'editor.floor',
  wall: 'editor.wallsAndCeiling',
  openings: 'editor.openings',
  structures: 'editor.structures.title',
  lighting: 'editor.lighting',
};

/**
 * Swatch previews by material key. Painting one costs tens of milliseconds, so the ones not made
 * yet are painted one per timer tick after the panel is up (a long list must not freeze it while
 * it opens); previews made earlier are taken at once.
 */
function useSwatchPreviews(items: MaterialDef[]): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      items.flatMap((m) => {
        const url = cachedSurfacePreview(m.key);
        return url ? [[m.key, url] as const] : [];
      }),
    ),
  );
  // A string, so the effect restarts only when the set of materials really changes.
  const keyList = items.map((m) => m.key).join('|');
  useEffect(() => {
    const keys = keyList.split('|');
    let cancelled = false;
    let timer: number | undefined;
    let index = 0;
    const next = () => {
      if (cancelled) return;
      const ready: Record<string, string> = {};
      while (index < keys.length) {
        const key = keys[index++]!;
        const cached = cachedSurfacePreview(key);
        ready[key] = cached ?? surfacePreviewUrl(key);
        if (!cached) break; // painted a new one: yield to the browser before the next
      }
      setUrls((current) => ({ ...current, ...ready }));
      if (index < keys.length) timer = window.setTimeout(next, 0);
    };
    timer = window.setTimeout(next, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [keyList]);
  return urls;
}

function Swatches({
  items,
  current,
  onPick,
}: {
  items: MaterialDef[];
  current: string;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const previews = useSwatchPreviews(items);
  const collapseSheetAfterPick = useEditorStore((s) => s.collapseSheetAfterPick);
  return (
    <div className="grid grid-cols-3 gap-3 md:grid-cols-4">
      {items.map((m) => (
        <button
          key={m.key}
          type="button"
          onClick={(event) => {
            // 60-B: a pointer pick lowers the phone sheet so the change shows; keyboard picks (detail 0) keep the place (S6).
            const sheet = useEditorStore.getState().sheet;
            onPick(m.key);
            if (event.detail > 0) collapseSheetAfterPick(sheet);
          }}
          aria-pressed={current === m.key}
          className={cn(
            'overflow-hidden rounded-xl bg-white text-left ring-2 transition-shadow',
            current === m.key ? 'ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
          )}
        >
          {previews[m.key] ? (
            <img
              src={previews[m.key]}
              alt=""
              decoding="async"
              className="aspect-square w-full object-cover"
              draggable={false}
            />
          ) : (
            <div
              aria-hidden
              className="aspect-square w-full"
              style={{ backgroundColor: m.color }}
            />
          )}
          <p className="px-2 py-1.5 text-xs font-medium">{t(`editor.materials.${m.nameKey}`)}</p>
        </button>
      ))}
    </div>
  );
}

/** FR-DSN-06: floor material from the library, applied within 1 s (it is a colour swap). */
function FloorTab() {
  const current = useEditorStore((s) => s.scene?.floor);
  const setFloor = useEditorStore((s) => s.setFloor);
  if (!current) return null;
  return <SurfacePicker target="FLOOR" current={current} onPick={setFloor} hideLibrary>
    <LibraryScrollMemory memoryKey="FLOOR" />
    <Swatches items={FLOOR_MATERIALS} current={current.productId || current.colorHex ? '' : current.key} onPick={setFloor} />
  </SurfacePicker>;
}

/** 60-F: records/restores the library tab's scroll (it is mounted only with that tab). */
function LibraryScrollMemory({ memoryKey, group }: { memoryKey: SurfaceMemoryKey; group?: string }) {
  useLibraryScrollMemory(useSheetScrollBox(), surfaceLibraryScrollKey(memoryKey, group));
  return null;
}

const WALL_GROUPS: MaterialGroup[] = ['paint', 'brick', 'wallpaper'];

/**
 * Wall and ceiling share one picker; only the wall panel adds the per-surface target row. 60-F: the group chip is
 * remembered per surface type (`memoryKey`), and so is the library scroll unless `scrollMemory` is off (S4).
 */
function WallMaterialPicker({
  current,
  onPick,
  memoryKey,
  scrollMemory = true,
}: {
  current: string;
  onPick: (key: string) => void;
  memoryKey: SurfaceMemoryKey;
  scrollMemory?: boolean;
}) {
  const { t } = useTranslation();
  const [group, setGroupState] = useState<MaterialGroup | undefined>(() => {
    const saved = readSurfaceNav(memoryKey).group;
    return WALL_GROUPS.find((g) => g === saved);
  });
  const setGroup = (value: MaterialGroup | undefined) => {
    setGroupState(value);
    writeSurfaceNav(memoryKey, { group: value });
  };
  return (
    <>
      {scrollMemory && <LibraryScrollMemory memoryKey={memoryKey} group={group} />}
      <ChipRow className="-mx-5 mb-3 px-5">
        <Chip active={group === undefined} onClick={() => setGroup(undefined)}>
          {t('editor.wallGroups.all')}
        </Chip>
        {WALL_GROUPS.map((g) => (
          <Chip key={g} active={group === g} onClick={() => setGroup(g)}>
            {t(`editor.wallGroups.${g}`)}
          </Chip>
        ))}
      </ChipRow>
      {group ? (
        <Swatches items={wallMaterialsInGroup(group)} current={current} onPick={onPick} />
      ) : (
        <div className="space-y-5">
          {groupedWallMaterials().map((section) => (
            <section key={section.group}>
              <h3 className="mb-2 text-xs font-semibold text-ink-600">
                {t(`editor.wallGroups.${section.group}`)}
              </h3>
              <Swatches items={section.items} current={current} onPick={onPick} />
            </section>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * FR-DSN-07: wall colour per wall or for all walls. 60-F: the sheet is "Duvar ve tavan"; its Tavan chip (after the room
 * walls, before columns and interior walls) shows the ceiling picker, which used to be a sheet of its own.
 */
function WallTab() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const setWall = useEditorStore((s) => s.setWall);
  const target = useEditorStore((s) => s.wallTarget);
  const setTarget = useEditorStore((s) => s.setWallTarget);
  const startWallPick = useEditorStore((s) => s.startWallPick);
  const setStructureMaterial = useEditorStore((s) => s.setStructureMaterial);
  if (!scene || !room) return null;
  const walls = wallsOf(room.floorPolygon);
  // 53-C: columns and interior walls are targets here too, numbered as in Kolon & duvar. Their
  // material is the same `structureFinishes` entry the structure card writes.
  const structures = room.structures ?? [];
  const ceiling = target === 'ceiling';
  // 60-F B1: the ceiling target is checked before any wall lookup, so it never reaches `setWall(material, undefined)`
  // (which would repaint every wall).
  const structureId = ceiling ? null : structureTargetId(target);
  const wallCurrent = (): MaterialRef =>
    structureId !== null
      ? structureSurfaceRef(scene, structureId)
      : target === 'all'
        ? scene.defaultWall
        : (scene.walls.find((w) => w.wallIndex === target)?.material ?? scene.defaultWall);
  const apply = (material: string | MaterialRef) =>
    structureId !== null
      ? setStructureMaterial(structureId, material)
      : setWall(material, typeof target === 'number' ? target : undefined);
  return (
    <>
      <Button variant="secondary" size="sm" className="mb-3" onClick={() => startWallPick()}>
        {t('editor.pickWall')}
      </Button>
      <ChipRow className="-mx-5 mb-3 px-5">
        <Chip active={target === 'all'} onClick={() => setTarget('all')}>
          {t('editor.allWalls')}
        </Chip>
        {walls.map((w) => (
          <Chip
            key={w.index}
            active={target === w.index}
            onClick={() => setTarget(w.index)}
            title={`${w.length.toFixed(1)} m`}
          >
            {t('editor.wallN', { n: w.index + 1 })}
          </Chip>
        ))}
        <Chip active={ceiling} onClick={() => setTarget('ceiling')}>
          {t('editor.ceiling')}
        </Chip>
        {structures.map((s) => (
          <Chip
            key={s.id}
            active={structureId === s.id}
            onClick={() => setTarget(`structure:${s.id}`)}
          >
            {t(s.kind === 'COLUMN' ? 'editor.structures.columnN' : 'editor.structures.wallN', {
              n: structures.filter((x) => x.kind === s.kind).indexOf(s) + 1,
            })}
          </Chip>
        ))}
      </ChipRow>
      {/* Keyed by surface target: WALL <-> CEILING remounts the picker (fresh query, its own remembered tab). */}
      {ceiling ? <CeilingPicker key="CEILING" /> : <WallSurfacePicker current={wallCurrent()} onPick={apply} />}
    </>
  );
}

/** Task 13: an automatic strip along every wall's base, off by default so existing designs render
 * unchanged. Colour is limited to the plain-paint wall materials, not a library of its own. */
function BaseboardSection() {
  const { t } = useTranslation();
  const headingId = useId();
  // The separator belongs between the dimensions and this section; without a room id the dimensions render nothing.
  const afterDimensions = useEditorStore((s) => Boolean(s.room && s.roomId));
  const baseboard = useEditorStore((s) => s.scene?.baseboard);
  const setBaseboardMaterial = useEditorStore((s) => s.setBaseboardMaterial);
  const setBaseboardHeight = useEditorStore((s) => s.setBaseboardHeight);
  const setBaseboardThickness = useEditorStore((s) => s.setBaseboardThickness);
  const on = Boolean(baseboard);
  const paints = wallMaterialsInGroup('paint');
  // A range input always holds a valid number, so (unlike the text fields elsewhere in this file)
  // it can stay fully store-controlled — no local draft state needed to survive an external update
  // mid-edit.
  const heightCm = cm(baseboard?.height ?? 0.1);
  const thicknessMm = Math.round((baseboard?.thickness ?? DEFAULT_BASEBOARD_THICKNESS) * 1000);
  const commitHeight = (raw: string, transient: boolean) => {
    const centimetres = Number(raw);
    if (Number.isFinite(centimetres)) setBaseboardHeight(fromCm(raw), { transient });
  };
  const commitThickness = (raw: string, transient: boolean) => {
    const millimetres = Number(raw);
    if (Number.isFinite(millimetres)) setBaseboardThickness(millimetres / 1000, { transient });
  };
  return (
    // 60-F: its own section of "Odayı özelleştir", below "Ölçüleri kaydet"; applied at once (undo), not a draft.
    <section
      aria-labelledby={headingId}
      data-testid="baseboard-section"
      className={cn(afterDimensions && 'mt-6 border-t border-ink-200 pt-5')}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 id={headingId} className="text-sm font-semibold">
          {t('editor.baseboard')}
        </h3>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={t('editor.baseboardOnOff')}
          onClick={() => setBaseboardMaterial(on ? null : (paints[0]?.key ?? null))}
          className={cn(
            'min-h-11 min-w-11 rounded-full px-3 text-xs font-medium',
            on ? 'bg-emerald-500 text-white' : 'bg-ink-200 text-ink-600',
          )}
        >
          {on ? t('editor.on') : t('editor.off')}
        </button>
      </div>
      <p className="mt-1 text-xs text-ink-500">{t('editor.baseboardLiveHint')}</p>
      {on && (
        <>
          <label className="mt-3 block text-xs font-medium text-ink-700">
            {t('editor.baseboardHeight')} · {heightCm} cm
            <input
              type="range"
              min={Math.round(BASEBOARD_HEIGHT_MIN * 100)}
              max={Math.round(BASEBOARD_HEIGHT_MAX * 100)}
              value={heightCm}
              aria-label={t('editor.baseboardHeight')}
              onChange={(event) => commitHeight(event.currentTarget.value, true)}
              onPointerUp={(event) => commitHeight(event.currentTarget.value, false)}
              onPointerCancel={(event) => commitHeight(event.currentTarget.value, false)}
              onLostPointerCapture={(event) => commitHeight(event.currentTarget.value, false)}
              onKeyUp={(event) => commitHeight(event.currentTarget.value, false)}
              className="mt-2 min-h-11 w-full accent-emerald-500"
            />
          </label>
          <label className="mt-3 block text-xs font-medium text-ink-700">
            {t('editor.baseboardThickness')} · {thicknessMm} mm
            <input
              type="range"
              min={Math.round(BASEBOARD_THICKNESS_MIN * 1000)}
              max={Math.round(BASEBOARD_THICKNESS_MAX * 1000)}
              step={1}
              value={thicknessMm}
              aria-label={t('editor.baseboardThickness')}
              onChange={(event) => commitThickness(event.currentTarget.value, true)}
              onPointerUp={(event) => commitThickness(event.currentTarget.value, false)}
              onPointerCancel={(event) => commitThickness(event.currentTarget.value, false)}
              onLostPointerCapture={(event) => commitThickness(event.currentTarget.value, false)}
              onKeyUp={(event) => commitThickness(event.currentTarget.value, false)}
              className="mt-2 min-h-11 w-full accent-emerald-500"
            />
          </label>
          <div className="mt-3">
            <Swatches items={paints} current={baseboard!.key} onPick={setBaseboardMaterial} />
          </div>
        </>
      )}
    </section>
  );
}

/** The wall/structure material picker of the "Duvar ve tavan" sheet (every wall chip shares its WALL memory). */
function WallSurfacePicker({ current, onPick }: { current: MaterialRef; onPick: (material: string | MaterialRef) => void }) {
  return (
    <SurfacePicker target="WALL" current={current} onPick={onPick} hideLibrary>
      <WallMaterialPicker memoryKey="WALL" current={current.productId || current.colorHex ? '' : current.key} onPick={onPick} />
    </SurfacePicker>
  );
}

/**
 * The ceiling's material (60-F: shown under the "Duvar ve tavan" sheet's Tavan chip). New choices use the wall library;
 * legacy ceiling keys remain visible and render unchanged.
 */
function CeilingPicker() {
  const ceiling = useEditorStore((s) => s.scene?.ceiling);
  const key = resolveCeilingKey(ceiling?.key);
  const current = { ...ceiling, key };
  const setCeiling = useEditorStore((s) => s.setCeiling);
  const legacy = CEILING_MATERIALS.find((m) => m.key === key);
  return (
    <SurfacePicker target="CEILING" current={current} onPick={setCeiling}>
      {legacy && (
        <div className="mb-4">
          <Swatches items={[legacy]} current={current.productId || current.colorHex ? '' : key} onPick={setCeiling} />
        </div>
      )}
      <WallMaterialPicker memoryKey="CEILING" current={current.productId || current.colorHex ? '' : key} onPick={setCeiling} />
    </SurfacePicker>
  );
}

/**
 * The procedural shape and colour choices of an opening card. A fitted product brings its own look, so they step aside (CV2-16d).
 * CV2-19 C: with `SHOW_BUILTIN_FINISHES` off they are also hidden for a DOOR that has at least one catalogue product that can be fitted
 * (the product picker is the way to choose its look). A door with no fitting product, a draft being placed, and every window keep them.
 */
function OpeningLook({
  opening,
  context,
  fitted,
  isDraft,
  children,
}: {
  opening: AnyOpening;
  context: OpeningFitContext;
  fitted: boolean;
  isDraft: boolean;
  children: ReactNode;
}) {
  const probe = !SHOW_BUILTIN_FINISHES && opening.type === 'DOOR' && !fitted && !isDraft;
  // Stable inputs: the parent builds a new object each render; the classification only depends on these values.
  const siblingsKey = JSON.stringify(context.siblings.map((x) => [x.offset, x.width]));
  /* eslint-disable react-hooks/exhaustive-deps */
  const stableContext = useMemo(() => context, [context.wallLength, context.ceilingHeight, context.wallDepth, context.interiorWall, siblingsKey]);
  const stableOpening = useMemo(
    () => ({ ...opening, type: 'DOOR' as const }),
    [opening.id, opening.width, opening.height, opening.sillHeight, opening.offset, opening.swing],
  );
  /* eslint-enable react-hooks/exhaustive-deps */
  const { classified } = useOpeningCandidates(stableOpening, stableContext, true, probe);
  if (fitted) return null;
  if (probe && hasFittableCandidate(classified)) return null;
  return <>{children}</>;
}

const NEW_OPENING_TYPES = ['DOOR', 'WINDOW'] as const;

const cm = (m: number) => String(Math.round(m * 100));
/** An emptied field is no number (and is refused), not 0: 0 is a real place. */
const fromCm = (s: string) => (s.trim() === '' ? Number.NaN : Number(s) / 100);
/** The draft of a size field in metres: the length fields of PRO-V2-14 put exact metres in it, the older ones cm. */
const metresIn = (s: string) => (mmInputEnabled() && s !== '' ? Number(s) : fromCm(s));

/** What a card's fields show: the size, and (GENEL-11) the place on the wall. */
interface SizeDraft {
  width: string;
  height: string;
  offset: string;
  sillHeight: string;
}
const SIZE_FIELDS = ['width', 'height', 'offset', 'sillHeight'] as const;

const sizeDraftOf = (o: Pick<AnyOpening, keyof SizeDraft>): SizeDraft => ({
  width: cm(o.width),
  height: cm(o.height),
  offset: cm(o.offset),
  sillHeight: cm(o.sillHeight),
});

const SWINGS = ['NONE', 'INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'] as const;

/**
 * 55-A/B: which way a door opens (saved with the room, like its size; a draft keeps it until
 * confirmed), and a view-only toggle that shows it open in 3D so what blocks it is plain to see.
 */
function DoorSwingControls({
  door,
  isDraft,
  busy,
  onSave,
  slide,
  sideBlocks,
}: {
  door: AnyOpening;
  isDraft: boolean;
  busy: boolean;
  onSave: (swing: AnyOpening['swing']) => void;
  /** CV2-16g1b-1b-UI: the fitted product slides (has a slide mode): two stack-side chips replace the hinge ones. */
  slide?: SlideProductSpec | null;
  sideBlocks?: Record<SlideSide, 'NO_STACK_SPACE' | null>;
}) {
  const { t } = useTranslation();
  const setOpeningDraftSwing = useEditorStore((s) => s.setOpeningDraftSwing);
  const open = useEditorStore((s) => Boolean(s.openDoors[door.id]));
  const toggleDoorOpen = useEditorStore((s) => s.toggleDoorOpen);
  const stackSide = slide ? effectiveStackSide(door.swing, slide) : null;
  // CV2-16g1b-1c: a barn on an interior wall can hang on either face; LEFT/RIGHT stays "seen from face 0".
  const faceChoice = slideFaceChoice(slide, door);
  return (
    <>
      <p className="mt-2 text-xs text-ink-500">{t(slide ? 'editor.slideSide.title' : 'editor.doorSwing.title')}</p>
      <ChipRow className="mt-1">
        {slide
          ? (['LEFT', 'RIGHT'] as const).map((label) => {
              // The chip's label is the viewer's side at the face the leaf hangs on; on face 1 it is the stored opposite (display only).
              const side = flipSideForFace(label, door.swing, faceChoice);
              return (
                <Chip
                  key={label}
                  active={stackSide === side}
                  disabled={busy || sideBlocks?.[side] != null}
                  title={sideBlocks?.[side] ? t('editor.openingNoStackSpace') : undefined}
                  onClick={() => {
                    const swing = stackSideAction(door.swing, side, faceChoice);
                    if (!swing) return;
                    if (isDraft) setOpeningDraftSwing(swing);
                    else onSave(swing);
                  }}
                >
                  {t(label === 'LEFT' ? 'editor.slideSide.left' : 'editor.slideSide.right')}
                </Chip>
              );
            })
          : SWINGS.map((swing) => (
              <Chip
                key={swing}
                active={door.swing === swing}
                disabled={busy}
                onClick={() => (isDraft ? setOpeningDraftSwing(swing) : onSave(swing))}
              >
                {swing === 'NONE' ? t('editor.doorSwing.none') : t(`rooms.openings.swings.${swing}`)}
              </Chip>
            ))}
      </ChipRow>
      {slide && faceChoice && (
        <>
          <p className="mt-2 text-xs text-ink-500">{t('editor.slideFace.title')}</p>
          <ChipRow className="mt-1">
            {([0, 1] as const).map((face) => (
              <Chip
                key={face}
                active={faceButtonPressed(door.swing, face)}
                disabled={busy}
                onClick={() => {
                  const swing = faceAction(door.swing, face, slide);
                  if (!swing) return;
                  if (isDraft) setOpeningDraftSwing(swing);
                  else onSave(swing);
                }}
              >
                {t(face === 0 ? 'editor.slideFace.near' : 'editor.slideFace.far')}
              </Chip>
            ))}
          </ChipRow>
          <p className="mt-1 text-xs text-ink-500">{t('editor.slideFace.hint')}</p>
        </>
      )}
      {slide &&
        (['LEFT', 'RIGHT'] as const)
          .filter((side) => sideBlocks?.[side])
          .map((side) => {
            // Named as the chip is labelled: the viewer's side (stored side flipped on face 1).
            const shown = flipSideForFace(side, door.swing, faceChoice);
            return (
              // Visible text, so a touch user (no hover title) learns which side is blocked and why.
              <p key={side} role="status" className="mt-1 text-xs text-ink-500">
                {t('editor.slideSide.blocked', { side: t(shown === 'LEFT' ? 'editor.openingProducts.left' : 'editor.openingProducts.right') })}
              </p>
            );
          })}
      {door.swing !== 'NONE' && (
        <Button size="sm" variant="secondary" className="mt-2" aria-pressed={open} onClick={() => toggleDoorOpen(door.id)}>
          {t(open ? 'editor.doorSwing.close' : 'editor.doorSwing.open')}
        </Button>
      )}
    </>
  );
}

/**
 * 54-C / 57-D: a window's (CV2-16g1b-3: or an outer-wall door's) curtain rail. Curtains hang only from one, so the window card offers a
 * ceiling korniş (fixed under the ceiling) or a wall rail (its height set here); once there is
 * one, a toggle switches it in place. Removing one that carries curtains asks first, because the
 * curtains go with it.
 */
function CurtainRailControls({ opening: o }: { opening: RoomOpening }) {
  const { t } = useTranslation();
  const rails = useEditorStore((s) => s.scene?.curtainRails);
  const addCurtainRail = useEditorStore((s) => s.addCurtainRail);
  const setCurtainRailLength = useEditorStore((s) => s.setCurtainRailLength);
  const setCurtainRailMount = useEditorStore((s) => s.setCurtainRailMount);
  const setCurtainRailHeight = useEditorStore((s) => s.setCurtainRailHeight);
  const removeCurtainRail = useEditorStore((s) => s.removeCurtainRail);
  const siblings = useEditorStore((s) => s.room?.openings);
  const layersEnabled = useEditorStore((s) => s.curtainLayersEnabled);
  const room = useEditorStore((s) => s.room);
  const rail = railOverOpening(rails, o, siblings);
  const hanging = useEditorStore((s) =>
    rail && s.scene && s.room ? curtainsOnRail(s.scene, s.room, s.products, rail.id).length : 0,
  );
  const [confirming, setConfirming] = useState(false);
  if (!rail)
    return (
      <div className="mt-3 flex flex-wrap gap-2 border-t border-ink-200 pt-3">
        <Button
          size="sm"
          variant="secondary"
          className="flex-1"
          onClick={() => addCurtainRail(o.id, 'CEILING')}
        >
          {t('editor.curtainRail.addCeiling')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="flex-1"
          onClick={() => addCurtainRail(o.id, 'WALL')}
        >
          {t('editor.curtainRail.addWall')}
        </Button>
      </div>
    );
  const mount = railMount(rail);
  const kind = mount === 'CEILING' ? 'Ceiling' : 'Wall';
  return (
    <div
      className="mt-3 border-t border-ink-200 pt-3"
      data-testid="curtain-rail-controls"
      data-mount={mount}
    >
      <p className="text-xs text-ink-500">{t('editor.curtainRail.mount')}</p>
      <ChipRow className="mt-1">
        {(['CEILING', 'WALL'] as const).map((m) => (
          <Chip key={m} active={mount === m} onClick={() => setCurtainRailMount(rail.id, m)}>
            {t(
              m === 'CEILING' ? 'editor.curtainRail.mountCeiling' : 'editor.curtainRail.mountWall',
            )}
          </Chip>
        ))}
      </ChipRow>
      <div className="mt-2 flex items-end gap-2">
        <RailCmField
          key={`length-${rail.id}-${rail.length}`}
          label={t(`editor.curtainRail.length${kind}`)}
          metres={rail.length}
          min="30"
          testId="curtain-rail-length"
          onCommit={(m) => setCurtainRailLength(rail.id, m)}
        />
        {mount === 'WALL' && (
          <RailCmField
            key={`height-${rail.id}-${rail.height}`}
            label={t('editor.curtainRail.height')}
            metres={rail.height}
            min="50"
            testId="curtain-rail-height"
            onCommit={(m) => setCurtainRailHeight(rail.id, m)}
          />
        )}
      </div>
      {confirming && hanging > 0 ? (
        <div
          className="mt-2 flex flex-wrap items-center gap-2"
          role="group"
          aria-label={t(`editor.curtainRail.remove${kind}`)}
        >
          <span className="min-w-0 basis-full text-sm text-ink-700 sm:basis-auto">
            {t('editor.curtainRail.confirmRemove', { count: hanging })}
          </span>
          {/* The two actions stay on one line, even at phone width. */}
          <div
            className="flex shrink-0 flex-nowrap items-center gap-2"
            data-testid="curtain-rail-confirm-actions"
          >
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                removeCurtainRail(rail.id);
                setConfirming(false);
              }}
            >
              {t('editor.curtainRail.confirm')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => (hanging > 0 ? setConfirming(true) : removeCurtainRail(rail.id))}
        >
          {t(`editor.curtainRail.remove${kind}`)}
        </Button>
      )}
      {/* CV2-21c: the layers block, only with the layered-rail flag on (flag off: the card is exactly as before). */}
      {layersEnabled && room && <CurtainLayerControls rail={rail} room={room} />}
    </div>
  );
}

/**
 * Door / window shape + colour per opening (a curated set, like materials), plus adding and
 * removing openings themselves — a room-level change, PATCHed through `PATCH /rooms/:id`
 * immediately (not part of the scene's own dirty/undo/"Kaydet" cycle). A newly added opening is
 * placed at a free spot on its wall and left as the "draft": draggable in the 3D view like a WALL
 * item, confirmed or discarded from its card here.
 */
function OpeningsTab() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const roomId = useEditorStore((s) => s.roomId);
  const setOpeningFinish = useEditorStore((s) => s.setOpeningFinish);
  const activeOpeningId = useEditorStore((s) => s.activeOpeningId);
  const setActiveOpening = useEditorStore((s) => s.setActiveOpening);
  const cards = useRef<Record<string, HTMLElement | null>>({});
  useEffect(() => {
    if (activeOpeningId) cards.current[activeOpeningId]?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [activeOpeningId]);
  useEffect(() => () => setActiveOpening(null), [setActiveOpening]);
  const draftOpeningId = useEditorStore((s) => s.draftOpeningId);
  const cancelOpeningDraft = useEditorStore((s) => s.cancelOpeningDraft);
  const resizeOpeningDraft = useEditorStore((s) => s.resizeOpeningDraft);
  const moveOpeningDraft = useEditorStore((s) => s.moveOpeningDraft);
  const startWallPick = useEditorStore((s) => s.startWallPick);
  const products = useEditorStore((s) => s.products);
  const openingPickFailed = useEditorStore((s) => s.openingPickFailed);
  const { persist: persistOpenings, pending } = useOpeningsPersist();
  const applyOpeningProduct = useApplyOpeningProduct();
  // Read from the cache the editor page already filled (`designCount` for the picker's note); never an extra request from here.
  const roomQuery = useQuery({ queryKey: ['room', roomId], queryFn: () => api<RoomView>(`/rooms/${roomId}`), enabled: false });
  // A dropped door/window that is still being saved keeps the cards busy too: two saves at once would answer 409.
  const moving = useOpeningMove((s) => s.request !== null);
  const update = { isPending: pending || moving };
  const [adding, setAdding] = useState(false);
  const [newType, setNewType] = useState<(typeof NEW_OPENING_TYPES)[number]>('DOOR');
  const [error, setError] = useState('');
  /** Only the fields that were typed in, per opening. */
  const [sizeDrafts, setSizeDrafts] = useState<Record<string, Partial<SizeDraft>>>({});
  /** PRO-V2-14: how often a card's length fields were filled from outside. */
  const [filled, setFilled] = useState<Record<string, number>>({});
  /**
   * Result of the last size save, shown inside that opening's card next to its button — the
   * panel-level error sits at the top of the list, out of view of a card scrolled further down.
   */
  const [sizeStatus, setSizeStatus] = useState<{
    id: string;
    tone: 'success' | 'danger';
    message: string;
  } | null>(null);
  // GENEL-11: a door/window being dragged in 3D shows its live place here; that replaces a place typed before.
  const liveMove = useOpeningMove((s) => s.live);
  const moveRefusal = useOpeningMove((s) => s.refusal);
  const draggable3d = useEditorStore((s) => s.cameraMode !== 'FLOOR_PLAN' && s.cameraMode !== 'WALKTHROUGH');
  /** The card itself changes the unconfirmed one: that is no drag, and its fields keep the focus. */
  const fromCard = useRef(false);
  useEffect(() => {
    const dragged = (id: string, fields: readonly (keyof SizeDraft)[]) => {
      setSizeStatus(null);
      setFilled((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
      setSizeDrafts((prev) => {
        const typed = { ...prev[id] };
        // The fields start over: a refused text goes, and its field shows the stored number again.
        for (const field of SIZE_FIELDS) if (fields.includes(field) || (mmInputEnabled() && typed[field] === '')) delete typed[field];
        return { ...prev, [id]: typed };
      });
    };
    const stops = [
      useOpeningMove.subscribe(({ live }, previous) => {
        if (live && live.id !== previous.live?.id) dragged(live.id, live.edge ? SIZE_FIELDS : ['offset', 'sillHeight']);
      }),
      // An unconfirmed one is dragged in the room itself, and only along its wall.
      useEditorStore.subscribe((now, previous) => {
        if (fromCard.current || now.room === previous.room || now.draftOpeningId === null || now.draftOpeningId !== previous.draftOpeningId) return;
        const [draft, before] = [openingDraftOf(now), openingDraftOf(previous)];
        if (draft && before && draft.offset !== before.offset) dragged(draft.id, ['offset']);
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
  useEffect(() => clearOpeningRefusal, []);

  if (!scene || !room || !roomId) return null;
  const walls = wallsOf(room.floorPolygon);
  const interiorWalls = (room.structures ?? []).filter((s) => s.kind === 'WALL');
  const allOpenings: AnyOpening[] = [...room.openings, ...(room.structureOpenings ?? [])];
  const hostLength = (o: AnyOpening) =>
    inInteriorWall(o)
      ? (interiorWalls.find((s) => s.id === o.structureId)?.width ?? 0)
      : (walls[o.wallIndex]?.length ?? 0);
  const wallDepthOf = (o: AnyOpening) =>
    inInteriorWall(o) ? (interiorWalls.find((s) => s.id === o.structureId)?.depth ?? WALL_THICKNESS) : WALL_THICKNESS;
  const siblingsOf = (o: AnyOpening) =>
    allOpenings.filter((x) =>
      x.id !== o.id &&
      (inInteriorWall(o)
        ? inInteriorWall(x) && x.structureId === o.structureId
        : !inInteriorWall(x) && x.wallIndex === o.wallIndex),
    );
  const hostLabel = (o: AnyOpening) =>
    inInteriorWall(o)
      ? t('editor.structures.wallN', { n: interiorWalls.findIndex((s) => s.id === o.structureId) + 1 })
      : t('editor.wallN', { n: o.wallIndex + 1 });

  // Only the draft's own "Onayla" saves it; every other card action leaves it an unsaved draft (GENEL-08).
  const persist = (openings: AnyOpening[], onError: (message: string) => void = setError, draft: 'keep' | 'confirm' = 'keep'): Promise<boolean> => {
    setError('');
    clearOpeningRefusal();
    return persistOpenings(openings, onError, { draft });
  };

  // The size and the place edit as cm strings, committed by the card's save button (or Enter).
  // Draft openings stay local until confirmation; existing openings PATCH on save.
  const draftFor = (o: AnyOpening): SizeDraft => ({
    ...sizeDraftOf(liveMove?.id === o.id ? movedOpening(o, liveMove) : o),
    ...sizeDrafts[o.id],
  });
  const fieldChanged = (o: AnyOpening, field: keyof SizeDraft): boolean => {
    const typed = sizeDrafts[o.id]?.[field];
    return typed !== undefined && (mmInputEnabled() ? metresIn(typed) !== o[field] : typed !== sizeDraftOf(o)[field]) && (field !== 'sillHeight' || o.type === 'WINDOW');
  };
  const sizeChanged = (o: AnyOpening): boolean => SIZE_FIELDS.some((field) => fieldChanged(o, field));
  const setDraftField = (o: AnyOpening, field: keyof SizeDraft, value: string) => {
    setSizeStatus((status) => (status?.id === o.id ? null : status));
    clearOpeningRefusal();
    setSizeDrafts((prev) => ({ ...prev, [o.id]: { ...prev[o.id], [field]: value } }));
  };
  /** CV2-19 A: a fitted product fixes the opening's width and height (the model is a fixed size); only the sill (windows) stays free. */
  const isFitted = (o: AnyOpening): boolean => resolveOpeningProduct(scene, o, products) !== null;
  const commitSize = async (o: AnyOpening) => {
    if (!sizeChanged(o)) return; // nothing typed: nothing to send
    const fail = (message: string) => setSizeStatus({ id: o.id, tone: 'danger', message });
    setSizeStatus(null);
    clearOpeningRefusal();
    const resized = fieldChanged(o, 'width') || fieldChanged(o, 'height');
    if (isFitted(o) && resized) {
      fail(t('editor.openingSizeFitted'));
      return;
    }
    // A field that was not changed keeps its exact value: the text shows whole centimetres.
    const metres = (field: keyof SizeDraft) => (fieldChanged(o, field) ? metresIn(sizeDrafts[o.id]![field]!) : o[field]);
    const [width, height, offset, sillHeight] = SIZE_FIELDS.map(metres) as [number, number, number, number];
    const updated: AnyOpening = { ...o, width, height, offset, sillHeight };
    const fit = { wallLength: hostLength(o), ceilingHeight: room.ceilingHeight, siblings: siblingsOf(o) };
    // An unconfirmed one may still stand in front of a column; "Onayla" says so.
    const problem = o.id === draftOpeningId ? validateOpeningResize({ ...updated, ...fit }) : openingProblem(room, updated, fit);
    if (problem) {
      // RANGE does not say which value is wrong: when the same size is fine at the old place, it is the typed place.
      const place = { offset: o.offset, sillHeight: o.sillHeight };
      const badPlace = problem === 'RANGE' && validateOpeningResize({ ...updated, ...place, ...fit }) !== 'RANGE';
      fail(t(badPlace ? 'editor.openingPlaceInvalid' : openingProblemKey(problem, resized)));
      return;
    }
    if (o.id === draftOpeningId) {
      fromCard.current = true;
      resizeOpeningDraft({ width, height, sillHeight });
      moveOpeningDraft(offset);
      fromCard.current = false;
      setSizeDrafts((prev) => {
        const next = { ...prev };
        delete next[o.id];
        return next;
      });
      setSizeStatus({ id: o.id, tone: 'success', message: t('editor.openingSizeApplied') });
      return;
    }
    const ok = await persist(
      allOpenings.map((x) => (x.id === o.id ? updated : x)),
      fail,
    );
    if (ok) {
      setSizeDrafts((prev) => {
        const next = { ...prev };
        delete next[o.id];
        return next;
      });
      setSizeStatus({ id: o.id, tone: 'success', message: t('editor.openingSizeSaved') });
    }
  };

  // Task 50-A / CV2-16d0c: fitting a product is ONE atomic server call (the opening patch with the same fit/overlap checks as typing a
  // size, the room's other designs and the product together). The message shows in that opening's card.
  const pickProduct = async (o: AnyOpening, product: EditorProduct | null, patch: OpeningProductPatch | null) => {
    setSizeStatus(null);
    clearOpeningRefusal();
    try {
      await applyOpeningProduct({ openingId: o.id, product, patch });
      setSizeDrafts((prev) => {
        const next = { ...prev };
        delete next[o.id];
        return next;
      });
      return true;
    } catch (e) {
      setSizeStatus({ id: o.id, tone: 'danger', message: openingPickErrorText(t, e) });
      return false;
    }
  };

  const startAdd = () => {
    setError('');
    setAdding(true);
  };
  // Task 50-B: the wall is picked by clicking it in the room, like the wall sheet's "Duvar seç";
  // the new opening starts where the wall was clicked (see `finishWallPick`).
  const pickWall = () => {
    setAdding(false);
    setError('');
    if (showOpeningDraft()) return; // one came from the wall toolbar while this form was open (GENEL-08)
    startWallPick({ kind: 'opening', type: newType });
  };
  // Task 50-D: the draft (just added) opening's card comes first, so its size, shape and colour are
  // in view without scrolling past every other opening.
  const ordered = [...allOpenings].sort(
    (a, b) => Number(b.id === draftOpeningId) - Number(a.id === draftOpeningId),
  );

  const counters: Record<string, number> = {};
  // LV-8f-4: designed wall openings (`dz:` entries of the effective room) are listed after the scanned ones; `allOpenings` stays the room's own (the writers' input).
  const hasDesignedOpenings = designOf(effectiveRoom(room, scene)).wallOpenings.length > 0;
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{t('editor.openings')}</p>
        <Button
          size="sm"
          variant="secondary"
          disabled={adding || allOpenings.some((o) => o.id === draftOpeningId)}
          onClick={startAdd}
        >
          {t('editor.addOpening')}
        </Button>
      </div>

      {adding && (
        <section className="space-y-2 rounded-xl border border-emerald-300 bg-emerald-50 p-3">
          <p className="text-xs text-ink-500">{t('editor.addOpeningPickWall')}</p>
          <ChipRow className="mt-1">
            {NEW_OPENING_TYPES.map((ty) => (
              <Chip key={ty} active={newType === ty} onClick={() => setNewType(ty)}>
                {t(`editor.openingTypes.${ty}`)}
              </Chip>
            ))}
          </ChipRow>
          <div className="flex gap-2 pt-1">
            <Button size="sm" onClick={pickWall}>
              {t('editor.pickWall')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
              {t('editor.addOpeningCancel')}
            </Button>
          </div>
        </section>
      )}

      {error && <Alert tone="danger">{error}</Alert>}
      {openingPickFailed === 'noRoom' && !error && (
        <Alert tone="danger">{t('editor.addOpeningNoRoom')}</Alert>
      )}

      {allOpenings.length === 0 ? (
        !adding && !hasDesignedOpenings && <p className="text-sm text-ink-500">{t('editor.noOpenings')}</p>
      ) : (
        <>
          {/* Above the cards, not in the picked one: a line that appears on a press would push the pressed button away. */}
          {draggable3d && allOpenings.some((o) => o.id !== draftOpeningId) && (
            <p className="text-xs text-ink-500">{t('editor.openingMoveHint')}</p>
          )}
          {draggable3d && openingResize3dEnabled() && <p className="text-xs text-ink-500">{t('editor.openingResizeHint')}</p>}
          {ordered.map((o) => {
            // Numbered in room order, not display order, so "Kapı 2" stays "Kapı 2" while it is the draft.
            counters[o.type] = allOpenings
              .filter((x) => x.type === o.type)
              .findIndex((x) => x.id === o.id) + 1;
            const finish = resolveOpeningFinish(scene, o);
            const styles = o.type === 'DOOR' ? DOOR_STYLES : WINDOW_STYLES;
            const styleNs = o.type === 'DOOR' ? 'editor.doorStyles' : 'editor.windowStyles';
            const isDraft = o.id === draftOpeningId;
            // A fitted product brings its own look: the procedural shape/colour choices step aside.
            const fitted = isFitted(o);
            const fittedProduct = fitted ? resolveOpeningProduct(scene, o, products)!.product : null;
            // CV2-16g1b-1a-ii: the hole the product wants (a barn leaf overhangs a smaller hole), not its outer size.
            const fittedHole = fittedProduct ? openingHoleOf(fittedProduct.opening, fittedProduct) : null;
            // CV2-16g1b-1b-UI: a door whose product slides (has a slide mode) shows stack-side chips instead of the hinge ones.
            const slideSpec = o.type === 'DOOR' ? slideProductSpec(fittedProduct) : null;
            return (
              <section
                key={o.id}
                ref={(el) => { cards.current[o.id] = el; }}
                data-testid="opening-card"
                aria-current={activeOpeningId === o.id ? 'true' : undefined}
                onPointerDown={() => setActiveOpening(o.id)}
                onFocusCapture={() => setActiveOpening(o.id)}
                className={cn(
                  'rounded-xl border p-3',
                  isDraft ? 'border-emerald-400 bg-emerald-50' : 'border-ink-200 bg-ink-50',
                  activeOpeningId === o.id && 'ring-2 ring-emerald-500',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[13px] font-semibold">
                    {activeOpeningId === o.id && <span aria-hidden>✓ </span>}
                    {o.kind && kindAllowed(o.kind, o.type)
                      ? t(`editor.openingKinds.${o.kind}`)
                      : t(`editor.openingTypes.${o.type}`)}{' '}
                    {counters[o.type]}
                    <span className="font-normal text-ink-500">
                      {' '}
                      · {hostLabel(o)}
                    </span>
                  </p>
                  {!isDraft && (
                    <button
                      type="button"
                      aria-label={t('editor.removeOpening')}
                      title={t('editor.removeOpening')}
                      disabled={update.isPending}
                      onClick={() => void persist(allOpenings.filter((x) => x.id !== o.id))}
                      className="shrink-0 rounded-full p-1.5 text-ink-500 hover:bg-danger-600/10 hover:text-danger-600 disabled:opacity-50"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </div>
                {isDraft && (
                  <p className="mt-1 text-xs text-emerald-700">{t('editor.openingDraftHint')}</p>
                )}
                {/* noValidate: the range/fit checks give the inline message, not the browser bubble. */}
                <form
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault();
                    // A refused text is never saved as something else. Its field says why.
                    const refused = e.currentTarget.querySelector<HTMLElement>('[data-refused]');
                    if (refused) return refused.focus();
                    void commitSize(o);
                  }}
                >
                  {mmInputEnabled() && (
                    <OpeningSizeFields
                      type={o.type}
                      inInteriorWall={inInteriorWall(o)}
                      value={(field) => {
                        const typed = sizeDrafts[o.id]?.[field];
                        if (typed === undefined || (fitted && (field === 'width' || field === 'height'))) return (liveMove?.id === o.id ? movedOpening(o, liveMove) : o)[field];
                        return typed === '' ? null : metresIn(typed);
                      }}
                      fitted={fitted}
                      wallLength={hostLength(o)}
                      ceilingHeight={room.ceilingHeight}
                      filled={filled[o.id] ?? 0}
                      onChange={(field, metres) => setDraftField(o, field, metres === null ? '' : String(metres))}
                    />
                  )}
                  {!mmInputEnabled() && <div className="mt-2 grid grid-cols-2 gap-2">
                    <Field
                      className="min-w-0"
                      label={t('editor.openingWidth')}
                      type="number"
                      inputMode="decimal"
                      min="30"
                      max="600"
                      value={fitted ? cm(o.width) : draftFor(o).width}
                      disabled={fitted}
                      onChange={(e) => setDraftField(o, 'width', e.target.value)}
                    />
                    <Field
                      className="min-w-0"
                      label={t('editor.openingHeight')}
                      type="number"
                      inputMode="decimal"
                      min="30"
                      max="600"
                      value={fitted ? cm(o.height) : draftFor(o).height}
                      disabled={fitted}
                      onChange={(e) => setDraftField(o, 'height', e.target.value)}
                    />
                    <Field
                      className="min-w-0"
                      label={t(inInteriorWall(o) ? 'editor.openingOffsetInterior' : 'editor.openingOffset')}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      value={draftFor(o).offset}
                      onChange={(e) => setDraftField(o, 'offset', e.target.value)}
                    />
                    {o.type === 'WINDOW' && (
                      <Field
                        className="min-w-0"
                        label={t('editor.openingSillHeight')}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        max="300"
                        value={draftFor(o).sillHeight}
                        onChange={(e) => setDraftField(o, 'sillHeight', e.target.value)}
                      />
                    )}
                  </div>}
                  {fitted && <p className="mt-1 text-xs text-ink-500">{t('editor.openingSizeFitted')}</p>}
                  {fittedHole && (Math.abs(fittedHole.width - o.width) > 0.001 || Math.abs(fittedHole.height - o.height) > 0.001) && (
                    <p role="status" className="mt-1 text-xs text-warning-600">
                      {t('editor.openingSizeMisfit', { w: cm(fittedHole.width), h: cm(fittedHole.height) })}
                    </p>
                  )}
                  {moveRefusal?.id === o.id ? (
                    <Alert tone="danger" className="mt-2">
                      {moveRefusal.message}
                    </Alert>
                  ) : (
                    sizeStatus?.id === o.id && (
                      <Alert tone={sizeStatus.tone} className="mt-2">
                        {sizeStatus.message}
                      </Alert>
                    )
                  )}
                  <Button
                    type="submit"
                    block
                    size="sm"
                    variant="secondary"
                    className="mt-2 h-10 rounded-lg"
                    loading={update.isPending && sizeChanged(o)}
                    disabled={!sizeChanged(o)}
                  >
                    {t(isDraft ? 'editor.applyOpeningSize' : 'editor.saveOpeningSize')}
                  </Button>
                </form>
                {o.type === 'DOOR' && (
                  <DoorSwingControls
                    door={o}
                    isDraft={isDraft}
                    busy={update.isPending}
                    onSave={(swing) => void persist(allOpenings.map((x) => (x.id === o.id ? { ...o, swing } : x)))}
                    slide={slideSpec}
                    sideBlocks={slideSpec ? slideSideBlocks(slideSpec, o, { wallLength: hostLength(o), siblings: siblingsOf(o) }) : undefined}
                  />
                )}
                <OpeningLook
                  opening={o}
                  context={{ wallLength: hostLength(o), ceilingHeight: room.ceilingHeight, siblings: siblingsOf(o), wallDepth: wallDepthOf(o), ...(inInteriorWall(o) ? { interiorWall: true } : {}) }}
                  fitted={fitted}
                  isDraft={isDraft}
                >
                {o.type !== 'OPENING' && (
                  <>
                    <p className="mt-2 text-xs text-ink-500">{t('editor.shape')}</p>
                    <ChipRow className="mt-1">
                      {styles.map((s) => (
                        <Chip
                          key={s}
                          active={finish.style === s}
                          onClick={() => setOpeningFinish(o.id, { style: s })}
                        >
                          {t(`${styleNs}.${s}`)}
                        </Chip>
                      ))}
                    </ChipRow>
                  </>
                )}
                <>
                <p className="mt-2 text-xs text-ink-500">{t('editor.color')}</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {OPENING_COLORS.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      title={t(`editor.openingColors.${c.key}`)}
                      aria-label={t(`editor.openingColors.${c.key}`)}
                      aria-pressed={finish.colorKey === c.key}
                      onClick={() => setOpeningFinish(o.id, { color: c.key })}
                      className={cn(
                        'size-8 rounded-full border border-ink-950/10 ring-2 ring-offset-2 ring-offset-ink-50 transition-shadow',
                        finish.colorKey === c.key ? 'ring-emerald-500' : 'ring-transparent',
                      )}
                      style={{ backgroundColor: c.hex }}
                    />
                  ))}
                </div>
                </>
                </OpeningLook>
                {/* A SURFACE barn is offered no new rail (CV2-16g1b-1a-i); one that already hangs there stays editable and removable. */}
                {!isDraft &&
                  (openingTakesCurtainRail(o, fittedProduct?.opening) || ('wallIndex' in o && railOverOpening(scene.curtainRails, o, room.openings) !== null)) &&
                  !inInteriorWall(o) && (
                  <CurtainRailControls opening={o} />
                )}
                {!isDraft && o.type !== 'OPENING' && (
                  <OpeningProductPicker
                    opening={{ ...o, type: o.type }}
                    context={{ wallLength: hostLength(o), ceilingHeight: room.ceilingHeight, siblings: siblingsOf(o), wallDepth: wallDepthOf(o), ...(inInteriorWall(o) ? { interiorWall: true } : {}) }}
                    apply={(product, patch) => pickProduct(o, product, patch)}
                    interiorWallId={inInteriorWall(o) ? o.structureId : undefined}
                    otherDesigns={Math.max(0, (roomQuery.data?.designCount ?? 1) - 1)}
                  />
                )}
                {isDraft && (
                  <div className="mt-3 flex gap-2">
                    <Button
                      size="sm"
                      loading={update.isPending}
                      onClick={() => {
                        const latest = useEditorStore.getState().room;
                        if (latest) void persist([...latest.openings, ...(latest.structureOpenings ?? [])], setError, 'confirm');
                      }}
                    >
                      {t('editor.openingDraftConfirm')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={update.isPending}
                      onClick={() => {
                        cancelOpeningDraft();
                        setSizeDrafts((prev) => {
                          const next = { ...prev };
                          delete next[o.id];
                          return next;
                        });
                        setError('');
                      }}
                    >
                      {t('editor.openingDraftCancel')}
                    </Button>
                  </div>
                )}
              </section>
            );
          })}
        </>
      )}
      <DesignedOpeningCards />
    </div>
  );
}

function compassDirection(azimuth: number, t: (key: string) => string) {
  const directions = [
    'north',
    'northEast',
    'east',
    'southEast',
    'south',
    'southWest',
    'west',
    'northWest',
  ];
  return t(`editor.compass.${directions[Math.round((((azimuth % 360) + 360) % 360) / 45) % 8]}`);
}

function CompassDial({
  azimuth,
  onChange,
}: {
  azimuth: number;
  onChange: (azimuth: number, transient: boolean) => void;
}) {
  const { t } = useTranslation();
  const pointer = useRef<number | null>(null);
  const keyboard = useRef(false);
  const last = useRef(azimuth);
  const fromPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const degrees =
      (Math.atan2(
        event.clientX - (rect.left + rect.width / 2),
        -(event.clientY - (rect.top + rect.height / 2)),
      ) *
        180) /
      Math.PI;
    return (degrees + 360) % 360;
  };
  const change = (value: number, transient: boolean) => {
    const next = Math.max(0, Math.min(360, value));
    last.current = next;
    onChange(next, transient);
  };
  const finishPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointer.current !== event.pointerId) return;
    event.preventDefault();
    change(fromPointer(event), false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    pointer.current = null;
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={t('editor.azimuth')}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(azimuth)}
      aria-valuetext={t('editor.azimuthValue', {
        degrees: Math.round(azimuth),
        direction: compassDirection(azimuth, t),
      })}
      className="relative mx-auto mt-2 size-40 touch-none rounded-full border-2 border-amber-400 bg-amber-50 outline-none ring-offset-2 focus-visible:ring-2 focus-visible:ring-emerald-500"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        pointer.current = event.pointerId;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        change(fromPointer(event), true);
      }}
      onPointerMove={(event) => {
        if (pointer.current === event.pointerId) change(fromPointer(event), true);
      }}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      onLostPointerCapture={finishPointer}
      onKeyDown={(event) => {
        let next: number | null = null;
        const step = event.shiftKey ? 15 : 5;
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = azimuth + step;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = azimuth - step;
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = 360;
        if (next === null) return;
        event.preventDefault();
        keyboard.current = true;
        change(next, true);
      }}
      onKeyUp={() => {
        if (!keyboard.current) return;
        keyboard.current = false;
        onChange(last.current, false);
      }}
    >
      <span className="absolute left-1/2 top-1 -translate-x-1/2 text-xs font-bold text-ink-700">
        N
      </span>
      <span className="absolute inset-0" style={{ transform: `rotate(${azimuth}deg)` }}>
        <span className="absolute left-1/2 top-1/2 h-[42%] w-0.5 origin-top bg-amber-600" />
        <span className="absolute left-1/2 top-2 size-11 -translate-x-1/2 rounded-full border-2 border-white bg-amber-500 shadow" />
      </span>
    </div>
  );
}

/** Exterior sun controls plus the existing per-fixture controls. */
function LightingTab() {
  const { t } = useTranslation();
  const openCatalog = useEditorStore((s) => s.openCatalog);
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const editExterior = useEditorStore((s) => s.setExteriorLight);
  const resetExterior = useEditorStore((s) => s.resetExteriorLight);
  const setViewMode = useBakeStore((s) => s.setViewMode);
  const soloId = useBakeStore((s) => s.soloId);
  const setSolo = useBakeStore((s) => s.setSolo);
  const inventory = useMemo(() => new Map(room && scene
    ? renderLights({ room, scene, fixtures: fixtureDimsOf(products) }).map((light) => [light.id, light]) : []),
    [room, scene, products]);
  const setExteriorLight: typeof editExterior = (patch, options) => {
    setViewMode(null);
    editExterior(patch, options);
  };
  const resetExteriorLight = () => {
    setViewMode(null);
    resetExterior();
  };
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const setAllFixturesOn = useEditorStore((s) => s.setAllFixturesOn);
  if (!scene || !room) return null;
  const fixtures = scene.items.filter(
    (i) => products[i.productId]?.fixtureType && products[i.productId]!.fixtureType !== 'NONE',
  );
  const exterior = resolveExterior(scene.lighting);
  const exteriorKelvin = renderExterior(scene.lighting).sun.cctK;
  // Every power control follows the design-wide default-spots switch.
  const isOn = (id: string) => {
    const item = fixtures.find((fixture) => fixture.id === id);
    return item ? fixtureOn(scene, item) : true;
  };
  // "All lamps" leaves the default-spots switch alone, so default spots held off by it are not part of its count.
  const switchable = fixtures.filter((fixture) => !(scene.lighting.defaultSpotsOn === false && isDefaultSpot(scene, fixture)));
  const onCount = switchable.filter((fixture) => isOn(fixture.id)).length;
  const allOn = switchable.length > 0 && onCount === switchable.length;
  return (
    <>
      <LightingInspection inventory={inventory} polygon={room.floorPolygon} />
      <LowLightBanner />
      <button type="button" onClick={() => openCatalog('aydinlatma')} className="mb-3 w-full rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white">
        {t('editor.addLightingProduct')}
      </button>
      <section className="rounded-xl border border-ink-200 bg-ink-50 p-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold">{t('editor.exteriorLight')}</p>
          <button
            type="button"
            onClick={resetExteriorLight}
            disabled={!scene.lighting.exterior}
            className="min-h-11 rounded-full px-3 text-xs font-medium ring-1 ring-ink-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('editor.resetExterior')}
          </button>
        </div>
        <p className="text-xs text-ink-600">{t('editor.lightSavedSun')}</p>
        <div
          role="radiogroup"
          aria-label={t('editor.exteriorMode')}
          className="mt-3 grid grid-cols-2 gap-2"
        >
          <button
            type="button"
            role="radio"
            aria-checked={exterior.mode !== 'MOON'}
            onClick={() => {
              if (exterior.mode === 'MOON') setExteriorLight({ mode: 'SUN', ...DAY_PRESET }, { transient: false });
              else setViewMode(null);
            }}
            className={cn(
              'flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium ring-1 transition-shadow',
              exterior.mode !== 'MOON'
                ? 'bg-white ring-2 ring-emerald-500'
                : 'bg-white ring-ink-200 hover:ring-ink-300',
            )}
          >
            <Sun className="size-4" aria-hidden />
            {t('editor.exteriorModeSun')}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={exterior.mode === 'MOON'}
            onClick={() => {
              if (exterior.mode !== 'MOON') setExteriorLight({ mode: 'MOON', ...NIGHT_PRESET }, { transient: false });
              else setViewMode(null);
            }}
            className={cn(
              'flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium ring-1 transition-shadow',
              exterior.mode === 'MOON'
                ? 'bg-white ring-2 ring-emerald-500'
                : 'bg-white ring-ink-200 hover:ring-ink-300',
            )}
          >
            <Moon className="size-4" aria-hidden />
            {t('editor.exteriorModeMoon')}
          </button>
        </div>
        <p className="mt-3 text-xs font-medium text-ink-700">
          {t('editor.azimuth')} · {Math.round(exterior.azimuth)}°
        </p>
        <CompassDial
          azimuth={exterior.azimuth}
          onChange={(azimuth, transient) => setExteriorLight({ azimuth }, { transient })}
        />
        <label className="mt-3 block text-xs font-medium text-ink-700">
          {t('editor.exteriorElevation')} · {Math.round(exterior.elevation)}°
          <input
            type="range"
            min={5}
            max={90}
            value={exterior.elevation}
            aria-label={t('editor.exteriorElevation')}
            onChange={(event) =>
              setExteriorLight(
                { elevation: Number(event.currentTarget.value) },
                { transient: true },
              )
            }
            onPointerUp={(event) =>
              setExteriorLight({ elevation: Number(event.currentTarget.value) })
            }
            onPointerCancel={(event) =>
              setExteriorLight({ elevation: Number(event.currentTarget.value) })
            }
            onLostPointerCapture={(event) =>
              setExteriorLight({ elevation: Number(event.currentTarget.value) })
            }
            onKeyUp={(event) => setExteriorLight({ elevation: Number(event.currentTarget.value) })}
            onBlur={(event) => setExteriorLight({ elevation: Number(event.currentTarget.value) })}
            className="mt-2 min-h-11 w-full accent-amber-500"
          />
        </label>
        <label className="mt-3 block text-xs font-medium text-ink-700">
          {t('editor.exteriorIntensity')} · {Math.round(exterior.intensity * 100)}%
          <input
            type="range"
            min={0}
            max={200}
            step={5}
            value={Math.round(exterior.intensity * 100)}
            aria-label={t('editor.exteriorIntensity')}
            onChange={(event) =>
              setExteriorLight(
                { intensity: Number(event.currentTarget.value) / 100 },
                { transient: true },
              )
            }
            onPointerUp={(event) =>
              setExteriorLight({ intensity: Number(event.currentTarget.value) / 100 })
            }
            onPointerCancel={(event) =>
              setExteriorLight({ intensity: Number(event.currentTarget.value) / 100 })
            }
            onLostPointerCapture={(event) =>
              setExteriorLight({ intensity: Number(event.currentTarget.value) / 100 })
            }
            onKeyUp={(event) =>
              setExteriorLight({ intensity: Number(event.currentTarget.value) / 100 })
            }
            onBlur={(event) =>
              setExteriorLight({ intensity: Number(event.currentTarget.value) / 100 })
            }
            className="mt-2 min-h-11 w-full accent-amber-500"
          />
        </label>
        <label className="mt-3 block text-xs font-medium text-ink-700">
          {t('editor.colorTemperature')} · {exteriorKelvin} K
          <input
            type="range"
            min={2000}
            max={6500}
            step={100}
            value={exteriorKelvin}
            aria-label={t('editor.colorTemperature')}
            onChange={(event) =>
              setExteriorLight(
                { colorTemp: Number(event.currentTarget.value) },
                { transient: true },
              )
            }
            onPointerUp={(event) =>
              setExteriorLight({ colorTemp: Number(event.currentTarget.value) })
            }
            onPointerCancel={(event) =>
              setExteriorLight({ colorTemp: Number(event.currentTarget.value) })
            }
            onLostPointerCapture={(event) =>
              setExteriorLight({ colorTemp: Number(event.currentTarget.value) })
            }
            onKeyUp={(event) => setExteriorLight({ colorTemp: Number(event.currentTarget.value) })}
            onBlur={(event) => setExteriorLight({ colorTemp: Number(event.currentTarget.value) })}
            className="mt-2 min-h-11 w-full accent-amber-500"
          />
          <span className="mt-1 flex justify-between text-[11px] font-normal text-ink-500">
            <span>{t('editor.warmEnd')}</span>
            <span>{t('editor.coolEnd')}</span>
          </span>
        </label>
        <p className="mt-3 text-xs text-ink-500">{t('editor.sunHint')}</p>
      </section>
      {/* CV3-10-4: "Gizli LED" works without any lamp (wall panels, niches, storage strips). */}
      <BuiltInLedControls className="mt-5" />
      <LightLinesSection className="mt-5" />
      <p className="mb-2 mt-5 text-sm font-semibold">{t('editor.lamps')}</p>
      {fixtures.length === 0 ? (
        <p className="text-sm text-ink-500">{t('editor.addLamp')}</p>
      ) : (
        <div className="space-y-2">
          <div className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-ink-200 bg-white p-3">
            <p className="truncate text-sm font-medium">{t('editor.allLamps')}</p>
            <button
              type="button"
              // A toggle button, not a switch: `aria-pressed` may be "mixed" (some lamps on); a press then turns every lamp on.
              aria-pressed={allOn ? true : onCount > 0 ? 'mixed' : false}
              aria-label={t('editor.allLampsOnOff')}
              onClick={() => setAllFixturesOn(!allOn)}
              className={cn(
                'min-h-11 min-w-11 rounded-full px-3 text-xs font-medium',
                allOn
                  ? 'bg-amber-400 text-ink-950'
                  : onCount > 0
                    ? 'bg-amber-100 text-ink-950'
                    : 'bg-ink-200 text-ink-600',
              )}
            >
              {allOn ? t('editor.on') : onCount > 0 ? `${onCount}/${switchable.length}` : t('editor.off')}
            </button>
          </div>
          <DefaultSpotsControls />
          <CapturedLightsControls />
          {fixtures.map((fixture) => {
            const light = scene.lighting.fixtures?.find((entry) => entry.itemId === fixture.id);
            const on = fixtureOn(scene, fixture);
            // A default spot held off by the default-spots switch: its own switch would change nothing visible.
            const heldOff = scene.lighting.defaultSpotsOn === false && isDefaultSpot(scene, fixture);
            const intensity = light?.intensity ?? 1;
            const percent = Math.round(intensity * 100);
            const source = inventory.get(fixture.id);
            const solo = soloId === fixture.id;
            const product = products[fixture.productId]!;
            const updateBrightness = (value: string, transient: boolean) =>
              setFixtureLight(fixture.id, { intensity: Number(value) / 100 }, { transient });
            return (
              <section key={fixture.id} className="rounded-xl border border-ink-200 bg-ink-50 p-3">
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{product.name}</p>
                    {heldOff && (
                      <p id={`held-off-${fixture.id}`} className="mt-1 text-xs text-ink-500">
                        {t('editor.defaultSpotsHeldOff')}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={t('editor.lightOnOff', { name: product.name })}
                    aria-disabled={heldOff || undefined}
                    aria-describedby={heldOff ? `held-off-${fixture.id}` : undefined}
                    onClick={() => !heldOff && setFixtureLight(fixture.id, { on: !on })}
                    className={cn(
                      'min-h-11 min-w-11 rounded-full px-3 text-xs font-medium',
                      on ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600',
                    )}
                  >
                    {on ? t('editor.on') : t('editor.off')}
                  </button>
                </div>
                <label className="mt-3 block text-xs font-medium text-ink-700">
                  {t('editor.brightness')} · {percent}%
                  <input
                    type="range"
                    min={0}
                    max={200}
                    step={5}
                    value={percent}
                    aria-label={t('editor.brightnessFor', { name: product.name })}
                    onChange={(event) => updateBrightness(event.currentTarget.value, true)}
                    onPointerUp={(event) => updateBrightness(event.currentTarget.value, false)}
                    onPointerCancel={(event) => updateBrightness(event.currentTarget.value, false)}
                    onLostPointerCapture={(event) =>
                      updateBrightness(event.currentTarget.value, false)
                    }
                    onKeyUp={(event) => updateBrightness(event.currentTarget.value, false)}
                    onBlur={(event) => updateBrightness(event.currentTarget.value, false)}
                    className="mt-2 min-h-11 w-full accent-amber-500"
                  />
                </label>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs tabular-nums text-ink-700" data-testid="fixture-flux">
                    {source ? t(source.estimated ? 'editor.lightEstimatedFlux' : 'editor.lightProductFlux',
                      { lm: Math.round(source.lumens), k: source.cctK }) : t('editor.off')}
                  </span>
                  <button
                    type="button" data-testid="lighting-solo" aria-pressed={solo}
                    disabled={!solo && (!on || !source?.lumens)}
                    className="min-h-11 rounded-lg px-3 text-xs font-medium ring-1 ring-ink-200 disabled:opacity-40 aria-pressed:bg-emerald-700 aria-pressed:text-white"
                    onClick={() => setSolo(solo ? null : fixture.id)}
                  >
                    {t(solo ? 'editor.lightEndSolo' : 'editor.lightSolo')}
                  </button>
                </div>
                {product.fixtureType === 'CHANDELIER' && <p className="mt-1 text-xs text-ink-600">{t('editor.lightBulbHint')}</p>}
                <FixtureProfileControls
                  item={fixture}
                  product={product}
                  light={light}
                  name={product.name}
                  room={room}
                  onChange={(patch) => setFixtureLight(fixture.id, patch)}
                />
                <RowCaption id={`cct-${fixture.id}`} name={product.name} text={t('editor.colorTemperature')} />
                <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-labelledby={`cct-${fixture.id}`}>
                  {[
                    { label: t('editor.presetColor'), value: null },
                    ...(product.fixtureType === 'SPOT' && lightSpecOf(fixture.productId)
                      ? // CV2-20: a spot product with a light spec offers its own colour temperatures (the preset chip stays).
                        lightSpecOf(fixture.productId)!.cct.map((kelvin) => ({
                          label: cctLabelKey(kelvin) ? t(cctLabelKey(kelvin)!) : `${kelvin} K`,
                          value: kelvin,
                        }))
                      : [
                          { label: t('editor.warm'), value: 2700 },
                          { label: t('editor.cct3000'), value: 3000 },
                          { label: t('editor.neutral'), value: 4000 },
                          { label: t('editor.cool'), value: 5500 },
                          { label: '6500 K', value: 6500 },
                        ]),
                  ].map((temperature) => (
                    <button
                      key={temperature.label}
                      type="button"
                      aria-pressed={(light?.colorTemp ?? null) === temperature.value}
                      onClick={() => setFixtureLight(fixture.id, { colorTemp: temperature.value })}
                      className={cn(
                        'min-h-11 rounded-full px-3 text-xs ring-1',
                        (light?.colorTemp ?? null) === temperature.value
                          ? 'bg-amber-100 ring-amber-500'
                          : 'bg-white ring-ink-200',
                      )}
                    >
                      {temperature.label}
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {/* S7-03 (Işık-3): client WebGPU lightmap bake (desktop) or phone sync notice. */}
      <BakeSection />
      <p className="mt-5 text-xs text-ink-500">{t('editor.lightingNote')}</p>
    </>
  );
}

/**
 * Room panel: one section at a time — "Odayı özelleştir" (dimensions + baseboard), floor, "Duvar ve tavan", openings,
 * structures, lighting. The rail's tools open the matching section.
 */
export function RoomSheet({ tab, onClose }: { tab: RoomTab; onClose: () => void }) {
  const { t } = useTranslation();
  // 60-F B3: the sheet's scroll box, for the surface pickers' scroll memory and the catalogue's auto-load.
  // Tagged with its tool: on a tool switch the old (detached) box is never handed to the new tool's pickers.
  const [attached, setAttached] = useState<{ tab: RoomTab; el: HTMLDivElement } | null>(null);
  const setBox = useCallback((el: HTMLDivElement | null) => setAttached(el ? { tab, el } : null), [tab]);
  const box = attached?.tab === tab ? attached.el : null;
  const lengthUnit = useLengthUnit();
  return (
    // 60-F review: keyed by tool, so another tool starts in a fresh scroll box at the top and restores its own memory.
    <Sheet key={tab} title={t(ROOM_TAB_LABEL[tab])} onClose={onClose} scrollRef={setBox}>
      <SheetScrollBoxContext.Provider value={box}>
        <div role="tabpanel">
          {/* PRO-V2-14: for Pro only, above the sections whose lengths follow it. */}
          {lengthUnit.canChoose && (tab === 'openings' || tab === 'structures') && (
            <div className="mb-4">
              <LengthUnitSwitch choice={lengthUnit} />
            </div>
          )}
          {tab === 'room' && (
            <>
              <DimensionsTab />
              {/* 60-F: a sibling of the dimensions, so their draft and "Ölçüleri kaydet" never include it (S3). */}
              <BaseboardSection />
            </>
          )}
          {tab === 'floor' && <FloorTab />}
          {tab === 'wall' && <WallTab />}
          {tab === 'openings' && <OpeningsTab />}
          {tab === 'structures' && (
            <StructuresTab
              materialPicker={(current, onPick) => (
                // S4: the card picker keeps its own tab/search/group memory and no scroll memory (it sits in one card).
                <SurfacePicker target="WALL" memoryKey="STRUCTURE" scrollMemory={false} current={current} onPick={onPick}>
                  <WallMaterialPicker
                    memoryKey="STRUCTURE"
                    scrollMemory={false}
                    current={current.productId || current.colorHex ? '' : current.key}
                    onPick={onPick}
                  />
                </SurfacePicker>
              )}
            />
          )}
          {tab === 'lighting' && <LightingTab />}
        </div>
      </SheetScrollBoxContext.Provider>
    </Sheet>
  );
}

/** FR-DSN-09: vendor-supplied variants only, no arbitrary recolouring. */
export function VariantSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const item = useEditorStore(selectSelectedItem);
  const product = useEditorStore((s) => (item ? s.products[item.productId] : undefined));
  const setVariant = useEditorStore((s) => s.setVariant);
  const member = useGroupAccess(item?.id) !== null;
  if (!item || !product) return null;
  // MOD-3 §3.2: a modular group member offers only its system's mapped finishes.
  if (member) return <MemberFinishSheet item={item} onClose={onClose} />;
  const variants = availableVariants(product);
  const family = hasFamily(product);
  const option = (active: boolean) =>
    cn(
      'flex w-full items-center gap-3 rounded-xl bg-white px-3 py-2 text-left text-sm ring-1 transition-shadow',
      active ? 'ring-2 ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
    );
  return (
    <Sheet title={t('editor.variant')} onClose={onClose}>
      <p className="mb-3 text-sm text-ink-700">{product.name}</p>
      {family && <FamilyOptionsSection item={item} product={product} />}
      {variants.length === 0 ? (
        family ? null : <p className="text-sm text-ink-500">{t('editor.noVariants')}</p>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setVariant(item.id, null)}
            className={option(item.variantId === null)}
          >
            {t('catalog.standard')}
          </button>
          {variants.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => setVariant(item.id, v.id)}
              className={option(item.variantId === v.id)}
            >
              {v.type === 'COLOUR' && (
                <span
                  className="size-5 rounded-full border border-ink-300"
                  style={{ background: v.value }}
                  aria-hidden
                />
              )}
              <span className="flex-1">{v.name}</span>
              {v.priceDelta !== 0 && (
                <span className="text-xs text-ink-500">
                  {v.priceDelta > 0 ? '+' : ''}
                  {v.priceDelta.toLocaleString('tr-TR')} TL
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {/* Tint options keep the size; a family option may not, so the note belongs to the tint list only. */}
      {variants.length > 0 && <p className="mt-4 text-xs text-ink-500">{t('catalog.variantsNote')}</p>}
    </Sheet>
  );
}
