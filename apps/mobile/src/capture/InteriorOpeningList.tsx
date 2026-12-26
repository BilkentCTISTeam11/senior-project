import type { StructureIssue, StructureOpeningIssue, StructureWarning } from '@keyif/scene-engine';
import { effectiveOpeningKind, type OpeningKind, type OpeningType, type RoomStructure, type StructureOpening } from '@keyif/scene-schema';
import { Pressable, Text, View } from 'react-native';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { formatLength } from '../rooms/configurator';
import { colors, radii, spacing } from '../theme';
import { Button, Card, Chip, ChipRow } from '../ui';
import { useAnnouncement } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { DROP_STEP_CM, dropCmOf, interiorWallNumbers, MAX_DROP_CM } from './interiorWallEdits';
import { OPENING_KINDS } from './openingEdits';
import { steppedThicknessCm, THICKNESS_STEPS, type WallFace } from './wallThickness';

interface InteriorOpening {
  /** Present on the review document's openings; a row without one cannot be selected. */
  id?: string;
  structureId: string;
  type: OpeningType;
  kind?: OpeningKind | null;
  width: number;
  offset: number;
}

import { numbered, PlanRow, spokenNumbered, type PlanRows } from './PlanRow';
/** P3-2g-g C4: the interior wall or interior-wall opening tapped in the single-room list (the plan highlights it). */
export interface InteriorSelection { kind: 'wall' | 'opening'; id: string }

/**
 * P3-2g-g C2: an interior wall's row, "İ1 · 1,85 m · 32 cm · açıklık yok" / "İ1 · 2,73 m · 10 cm · 3 açıklık", and its
 * spoken form. Shared by the home sheet and the single-room review.
 */
function wallRowTexts(t: TFunction, language: string, n: number, wall: Pick<RoomStructure, 'width' | 'depth'> & Partial<Pick<RoomStructure, 'kind' | 'drop'>>, count: number) {
  const thickness = Math.round(wall.depth * 100);
  const length = formatLength(wall.width, language);
  // P3-2g-i: a wall hanging from the ceiling ends its row with "tavandan 40 cm" / "hangs 40 cm".
  const drop = wall.kind === 'WALL' && wall.drop !== undefined ? t('capture.openings.interiorWallHangs', { drop: Math.round(wall.drop * 100) }) : '';
  const label = t(count ? 'capture.openings.interiorWallRow' : 'capture.openings.interiorWallRowPlain',
    { n, length: t('configurator.metres', { value: length }), thickness, count });
  const spoken = t(count ? 'capture.openings.interiorWallSpoken' : 'capture.openings.interiorWallSpokenPlain', { n, length, thickness, count });
  return { label: drop ? `${label} · ${drop}` : label, spoken: drop ? `${spoken}, ${drop}` : spoken };
}

/** A tappable row whose text keeps its own testID (the text itself, as the read-only rows had). */
function SelectableRow({ testID, textTestID, label, spoken, selected, onPress }: {
  testID: string; textTestID: string; label: string; spoken?: string; selected: boolean; onPress: () => void;
}) {
  return <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={spoken ?? label} onPress={onPress}
    style={({ pressed }) => [{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing[3], borderRadius: radii.md, borderWidth: 1,
      borderColor: colors.ink[200], backgroundColor: colors.white, opacity: pressed ? 0.75 : 1 }, selected ? SELECTED_ROW : undefined]}>
    <Text testID={textTestID} maxFontSizeMultiplier={MAX_FONT_SCALE}>{label}</Text>
  </Pressable>;
}

/**
 * P3-2g §6.3: the read-only "Openings in interior walls" section under the outer list of the single-room capture
 * review; rows are plain text otherwise (editing is in the home flow and the web editor). P3-2g-g C4/R12: it starts with
 * one row per WALL structure, plain ones included, numbered with `interiorWallNumbers` so İn matches the home sheet;
 * with `onSelect`, tapping a wall or an opening row selects it for the plan (again to clear). Walls in `removedIds`
 * (plain walls the save leaves out, R7) are numbered after the saved ones, so İn matches the saved room, and end in
 * "· kaldırılacak". The plan stays hidden from VoiceOver, so these rows are its accessible path. The home review uses
 * `InteriorWallList` (P3-2g-f).
 */
export function InteriorOpeningList({ structures, structureOpenings, removedIds, selected = null, onSelect, planRows }: {
  structures: readonly (Pick<RoomStructure, 'id' | 'kind' | 'width' | 'depth'> & Partial<Pick<RoomStructure, 'drop'>>)[];
  structureOpenings: readonly InteriorOpening[] | undefined;
  /** The single-room review's plan numbers and highlight (openings only; walls are İ1, İ2…). */
  planRows?: PlanRows;
  removedIds?: ReadonlySet<string>;
  selected?: InteriorSelection | null;
  onSelect?: (selection: InteriorSelection | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const removed = (id: string) => !!removedIds?.has(id);
  const kept = structures.filter((structure) => !removed(structure.id));
  const numbers = interiorWallNumbers(kept);
  for (const structure of structures) if (structure.kind === 'WALL' && removed(structure.id)) numbers.set(structure.id, numbers.size + 1);
  const walls = [...kept, ...structures.filter((structure) => removed(structure.id))].filter((structure) => structure.kind === 'WALL');
  const openingsOf = (id: string) => (structureOpenings ?? []).filter((opening) => opening.structureId === id).sort((a, b) => a.offset - b.offset);
  const rows = walls.flatMap((wall) => openingsOf(wall.id).map((opening) => ({
    id: opening.id,
    text: t('capture.openings.interiorRow', {
      kind: t(`capture.openings.kinds.${effectiveOpeningKind(opening)}`),
      width: t('configurator.metres', { value: formatLength(opening.width, i18n.language) }),
      n: numbers.get(wall.id),
    }),
  })));
  if (!walls.length) return null;
  const isSelected = (kind: InteriorSelection['kind'], id: string | undefined) => !!id && selected?.kind === kind && selected.id === id;
  const toggle = (kind: InteriorSelection['kind'], id: string) => onSelect?.(isSelected(kind, id) ? null : { kind, id });
  return <Card testID="capture-interior-openings" style={{ gap: spacing[2] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.interiorWallsTitle')}</Text>
    {walls.map((wall) => {
      const n = numbers.get(wall.id)!;
      const texts = wallRowTexts(t, i18n.language, n, wall, openingsOf(wall.id).length);
      const { label, spoken } = removed(wall.id)
        ? { label: t('capture.openings.interiorWallToRemove', { row: texts.label }), spoken: t('capture.openings.interiorWallToRemoveSpoken', { row: texts.spoken }) }
        : texts;
      return onSelect
        ? <SelectableRow key={wall.id} testID={`capture-review-interior-wall-row-${n}`} textTestID={`capture-review-interior-wall-${n}`} label={label}
          spoken={spoken} selected={isSelected('wall', wall.id)} onPress={() => toggle('wall', wall.id)} />
        : <Text key={wall.id} testID={`capture-review-interior-wall-${n}`} accessibilityLabel={spoken} maxFontSizeMultiplier={MAX_FONT_SCALE}>{label}</Text>;
    })}
    {rows.length > 0 && <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.interiorTitle')}</Text>}
    {rows.map((row, i) => {
      const n = row.id ? planRows?.interior[row.id] : undefined;
      return onSelect && row.id
        ? <PlanRow key={row.id} n={n} rows={planRows}><SelectableRow testID={`capture-interior-opening-row-${i}`} textTestID={`capture-interior-opening-${i}`} label={numbered(n, row.text)}
          spoken={spokenNumbered(n, row.text)} selected={isSelected('opening', row.id)} onPress={() => toggle('opening', row.id!)} /></PlanRow>
        : <Text key={row.id ?? i} testID={`capture-interior-opening-${i}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{row.text}</Text>;
    })}
    <Text testID="capture-interior-openings-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.interiorNote')}</Text>
  </Card>;
}

const SELECTED_ROW = { borderColor: colors.copper[600], borderWidth: 2 } as const;
/** One text per code: a wall that blocks two doors gives two equal issues. */
const uniqueCodes = <T extends { code: string }>(issues: readonly T[]): T[] =>
  issues.filter((issue, i) => issues.findIndex((other) => other.code === issue.code) === i);

/** P3-2g-h B4 (R8): the selected wall's thickness control in the home sheet. */
export interface WallThicknessControl {
  /** The face that stays put (the default, until the person picks one). */
  fixedFace: (id: string) => WallFace;
  onStep: (id: string, stepCm: number) => void;
  onFixedFace: (id: string, face: WallFace) => void;
}

/** P3-2e e2 (R4): the selected wall's height control in the saved-room sheet (the drop stepper, full height, make hanging). */
export interface WallHeightControl {
  /** "Tavandan sarkan yap" is offered only when the server carries `drop` (`structure-drop@1`). */
  canHang: boolean;
  /** The wall's drop range in cm; `max < min` means no headroom is left. */
  range: (id: string) => { min: number; max: number };
  onStep: (id: string, stepCm: number) => void;
  onFull: (id: string) => void;
  onHang: (id: string) => void;
}

/**
 * P3-2g-f §3/§4: "İç duvarlar" of the home review's openings sheet. One row per WALL structure ("İ1 · 2,73 m ·
 * 3 açıklık"), its openings indented beneath it. A tapped wall row is selected (the plan highlights it) and offers
 * "Bu iç duvar değil (kaldır)" and, with `thickness` (P3-2g-h B4), the thickness steps (±1/±5 cm, 5–50 cm) with the
 * "Sabit yüz: 1 / 2" chips; a tapped opening row offers the kind chips and "Kaldır". Every edit changes the sheet's
 * draft only; Save sends it. `numbers` are computed when the room loads, so they stay while the sheet is open; they are
 * recomputed from the saved room after a successful Save (and after a reload), so they may shift then.
 */
export function InteriorWallList({
  structures, structureOpenings, numbers, selectedWallId, selectedOpeningId, disabled, browsable = false, status = '',
  wallIssues = [], openingIssues = [], warnings = [], thickness, height, onSelectWall, onSelectOpening, onRemoveWall, onRemoveOpening, onKind,
}: {
  structures: readonly RoomStructure[];
  structureOpenings: readonly StructureOpening[];
  numbers: ReadonlyMap<string, number>;
  selectedWallId: string | null;
  selectedOpeningId: string | null;
  /** Edits locked (read-only sheet, or saving). */
  disabled: boolean;
  /** While `disabled`, rows can still be selected to read them (as the outer list). */
  browsable?: boolean;
  /** The last remove result, a polite live region. */
  status?: string;
  /** `validateStructures` / `validateStructureOpenings` issues of the draft, under their rows (they block Save). */
  wallIssues?: readonly StructureIssue[];
  openingIssues?: readonly StructureOpeningIssue[];
  /** P3-2g-i: `structureWarnings` of the draft (a beam hidden inside a dropped ceiling); they never block Save. */
  warnings?: readonly StructureWarning[];
  thickness?: WallThicknessControl;
  height?: WallHeightControl;
  onSelectWall: (id: string | null) => void;
  onSelectOpening: (id: string | null) => void;
  onRemoveWall: (id: string) => void;
  onRemoveOpening: (id: string) => void;
  onKind: (id: string, kind: OpeningKind) => void;
}) {
  const { t, i18n } = useTranslation();
  useAnnouncement(status || null);
  const walls = structures.filter((structure) => structure.kind === 'WALL' && numbers.has(structure.id));
  if (!walls.length && !status && !wallIssues.length && !openingIssues.length) return null;
  const hangingReason = t('capture.openings.hangingNoOpenings');
  const metres = (value: number) => t('configurator.metres', { value: formatLength(value, i18n.language) });
  const selectable = !disabled || browsable;
  // Issues without a listed row (TOO_MANY_STRUCTURES, a column, an opening without its host) still block Save: they
  // are shown in a general line above the rows.
  const wallIds = new Set(walls.map((wall) => wall.id));
  const listedOpenings = new Set(structureOpenings.filter((opening) => wallIds.has(opening.structureId)).map((opening) => opening.id));
  const general = [
    ...uniqueCodes(wallIssues.filter((issue) => !issue.structureId || !wallIds.has(issue.structureId)))
      .map((issue) => t(`capture.openings.structureReasons.${issue.code}`)),
    ...uniqueCodes(openingIssues.filter((issue) => !listedOpenings.has(issue.openingId)))
      .map((issue) => t(`capture.openings.structureOpeningReasons.${issue.code}`)),
  ];
  return <Card testID="capture-interior-walls" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.interiorWallsTitle')}</Text>
    {general.map((text, i) => <Text key={`general-${i}`} testID={`capture-interior-walls-issue-${i}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
      style={{ color: colors.danger }}>{text}</Text>)}
    {walls.map((wall) => {
      const n = numbers.get(wall.id)!;
      const openings = structureOpenings.filter((opening) => opening.structureId === wall.id).sort((a, b) => a.offset - b.offset);
      const selected = selectedWallId === wall.id;
      const issues = uniqueCodes(wallIssues.filter((issue) => issue.structureId === wall.id));
      const texts = wallRowTexts(t, i18n.language, n, wall, openings.length);
      return <View key={wall.id} testID={`capture-interior-wall-${n}`} style={{ gap: spacing[2] }}>
        <Button testID={`capture-interior-wall-row-${n}`} block variant="secondary" disabled={!selectable} style={selected ? SELECTED_ROW : undefined}
          accessibilityState={{ selected }} accessibilityLabel={texts.spoken}
          onPress={() => onSelectWall(selected ? null : wall.id)}>
          {texts.label}
        </Button>
        {selected && <Button testID={`capture-interior-wall-remove-${n}`} block variant="dangerOutline" disabled={disabled}
          onPress={() => onRemoveWall(wall.id)}>{t('capture.openings.interiorWallRemove')}</Button>}
        {selected && thickness && <ThicknessSteps n={n} depth={wall.depth} face={thickness.fixedFace(wall.id)} disabled={disabled}
          onStep={(step) => thickness.onStep(wall.id, step)} onFace={(face) => thickness.onFixedFace(wall.id, face)} />}
        {selected && height && <HeightControls n={n} wall={wall} hasOpenings={openings.length > 0} control={height} disabled={disabled} />}
        {selected && wall.drop !== undefined && <Text testID={`capture-interior-wall-hanging-note-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: colors.ink[700] }}>{hangingReason}</Text>}
        {warnings.filter((warning) => warning.structureId === wall.id).map((warning) => <Text key={warning.code} testID={`capture-interior-wall-warning-${n}-${warning.code}`}
          maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t(`capture.openings.structureWarnings.${warning.code}`)}</Text>)}
        {issues.map((issue, i) => <Text key={`${issue.code}-${i}`} testID={`capture-interior-wall-issue-${n}-${issue.code}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: colors.danger }}>{t(`capture.openings.structureReasons.${issue.code}`)}</Text>)}
        {openings.map((opening) => {
          const open = selectedOpeningId === opening.id;
          const kind = effectiveOpeningKind(opening);
          const label = t('capture.openings.interiorRow', { kind: t(`capture.openings.kinds.${kind}`), width: metres(opening.width), n });
          return <View key={opening.id} style={{ gap: spacing[2], paddingLeft: spacing[4] }}>
            <Button testID={`capture-interior-wall-opening-${opening.id}`} block variant="secondary" disabled={!selectable}
              style={open ? SELECTED_ROW : undefined} accessibilityState={{ selected: open }} accessibilityLabel={label}
              onPress={() => onSelectOpening(open ? null : opening.id)}>{label}</Button>
            {open && <>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.type')}</Text>
              <ChipRow>
                {OPENING_KINDS.map((value) => <Chip key={value} testID={`capture-interior-opening-kind-${value}`} active={kind === value} disabled={disabled || wall.drop !== undefined}
                  onPress={() => onKind(opening.id, value)}>{t(`capture.openings.kinds.${value}`)}</Chip>)}
              </ChipRow>
              {wall.drop !== undefined && <Text testID="capture-interior-opening-hanging-note" maxFontSizeMultiplier={MAX_FONT_SCALE}
                style={{ color: colors.ink[700] }}>{hangingReason}</Text>}
              <Button testID="capture-interior-opening-remove" size="sm" variant="dangerOutline" disabled={disabled}
                onPress={() => onRemoveOpening(opening.id)}>{t('capture.openings.interiorOpeningRemove')}</Button>
            </>}
            {uniqueCodes(openingIssues.filter((issue) => issue.openingId === opening.id)).map((issue, i) =>
              <Text key={`${issue.code}-${i}`} testID={`capture-interior-opening-issue-${opening.id}-${issue.code}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
                style={{ color: colors.danger }}>{t(`capture.openings.structureOpeningReasons.${issue.code}`)}</Text>)}
          </View>;
        })}
      </View>;
    })}
    <Text testID="capture-interior-walls-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.interiorWallsNote')}</Text>
    {!!status && <Text testID="capture-interior-status" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{status}</Text>}
  </Card>;
}

/**
 * P3-2g-h B4 (R8): "Kalınlık: 12 cm", the −5/−1/+1/+5 cm steps (a step that would leave 5–50 cm is disabled), and the
 * "Sabit yüz: 1 / 2" chips; the plan draws the fixed face as a copper line. Each step's result is the list's status.
 */
function ThicknessSteps({ n, depth, face, disabled, onStep, onFace }: {
  n: number; depth: number; face: WallFace; disabled: boolean; onStep: (stepCm: number) => void; onFace: (face: WallFace) => void;
}) {
  const { t } = useTranslation();
  const cm = Math.round(depth * 100);
  return <View testID={`capture-interior-wall-thickness-${n}`} style={{ gap: spacing[2] }}>
    <Text testID={`capture-interior-wall-thickness-value-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.wallThickness.value', { cm })}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {THICKNESS_STEPS.map((step) => {
        const thinner = step < 0;
        const size = Math.abs(step);
        return <Button key={step} testID={`capture-interior-wall-thickness-${thinner ? 'minus' : 'plus'}${size}`} size="sm" variant="secondary"
          disabled={disabled || steppedThicknessCm(depth, step) === null}
          accessibilityLabel={t(thinner ? 'capture.openings.wallThickness.thinnerLabel' : 'capture.openings.wallThickness.thickerLabel', { n, step: size, cm })}
          onPress={() => onStep(step)}>{t(thinner ? 'capture.openings.wallThickness.thinner' : 'capture.openings.wallThickness.thicker', { step: size })}</Button>;
      })}
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.wallThickness.fixedFace')}</Text>
      {([1, 2] as const).map((value) => <Chip key={value} testID={`capture-interior-wall-fixed-face-${value}`} active={face === value} disabled={disabled}
        accessibilityLabel={t('capture.openings.wallThickness.fixedFaceLabel', { face: value })} onPress={() => onFace(value)}>{String(value)}</Chip>)}
    </View>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.wallThickness.help')}</Text>
  </View>;
}

/**
 * P3-2e e2 (R4): a hanging wall shows "Tavandan sarkma: 40 cm", the −5/+5 cm steps (disabled at a limit, with the
 * reason in view) and "Tam boy yap"; a full wall without openings shows "Tavandan sarkan yap" (with the capability).
 * With no headroom for any drop the steps and the button are disabled and the headroom reason is shown.
 */
function HeightControls({ n, wall, hasOpenings, control, disabled }: {
  n: number; wall: RoomStructure; hasOpenings: boolean; control: WallHeightControl; disabled: boolean;
}) {
  const { t } = useTranslation();
  const cm = dropCmOf(wall);
  const { min, max } = control.range(wall.id);
  const noRoom = max < min;
  if (cm === null) {
    if (!control.canHang) return null;
    if (hasOpenings) return <Text testID={`capture-interior-wall-hang-reason-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.wallHeight.hangNeedsNoOpenings')}</Text>;
    return <View testID={`capture-interior-wall-height-${n}`} style={{ gap: spacing[2] }}>
      <Button testID={`capture-interior-wall-hang-${n}`} size="sm" variant="secondary" disabled={disabled || noRoom}
        accessibilityLabel={t('capture.openings.wallHeight.hangLabel', { n })} onPress={() => control.onHang(wall.id)}>{t('capture.openings.wallHeight.hang')}</Button>
      {noRoom && <Text testID={`capture-interior-wall-drop-reason-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.wallHeight.noHeadroom')}</Text>}
    </View>;
  }
  const lessOff = cm - DROP_STEP_CM < min, moreOff = cm + DROP_STEP_CM > max;
  const limit = noRoom ? t('capture.openings.wallHeight.noHeadroom')
    : moreOff ? t(max < MAX_DROP_CM ? 'capture.openings.wallHeight.limitHeadroom' : 'capture.openings.wallHeight.limitMax', { cm: Math.max(max, cm) }) : lessOff ? t('capture.openings.wallHeight.limitMin', { cm: min }) : '';
  return <View testID={`capture-interior-wall-height-${n}`} style={{ gap: spacing[2] }}>
    <Text testID={`capture-interior-wall-drop-value-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.wallHeight.value', { cm })}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <Button testID={`capture-interior-wall-drop-minus-${n}`} size="sm" variant="secondary" disabled={disabled || noRoom || lessOff}
        accessibilityLabel={t('capture.openings.wallHeight.lessLabel', { n, step: DROP_STEP_CM, cm })}
        onPress={() => control.onStep(wall.id, -DROP_STEP_CM)}>{t('capture.openings.wallHeight.less', { step: DROP_STEP_CM })}</Button>
      <Button testID={`capture-interior-wall-drop-plus-${n}`} size="sm" variant="secondary" disabled={disabled || noRoom || moreOff}
        accessibilityLabel={t('capture.openings.wallHeight.moreLabel', { n, step: DROP_STEP_CM, cm })}
        onPress={() => control.onStep(wall.id, DROP_STEP_CM)}>{t('capture.openings.wallHeight.more', { step: DROP_STEP_CM })}</Button>
    </View>
    {!!limit && <Text testID={`capture-interior-wall-drop-reason-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{limit}</Text>}
    <Button testID={`capture-interior-wall-full-${n}`} size="sm" variant="secondary" disabled={disabled}
      accessibilityLabel={t('capture.openings.wallHeight.fullLabel', { n })} onPress={() => control.onFull(wall.id)}>{t('capture.openings.wallHeight.full')}</Button>
  </View>;
}

/** One row of "Duvar olabilecek eşyalar": a captured object that may really be a wall. */
export interface WallCandidateRow {
  id: string;
  name: string;
  width: number;
  depth: number;
  height: number;
  /** Hidden in the draft (already turned into a wall, or hidden before). */
  hidden: boolean;
}

/**
 * P3-2g-f part C (§6, §12 A2): "Duvar olabilecek eşyalar". A tapped row is selected (the plan highlights its object)
 * and offers "İç duvar yap", or for a hidden object "Eşyayı geri getir" (which shows it again and keeps any wall).
 * `reasons` are the texts of the last refused "İç duvar yap" for that row.
 */
export function WallCandidateList({ candidates, selectedId, disabled, browsable = false, reasons, onSelect, onConvert, onShow }: {
  candidates: readonly WallCandidateRow[];
  selectedId: string | null;
  disabled: boolean;
  browsable?: boolean;
  reasons?: { id: string; texts: readonly string[] } | null;
  onSelect: (id: string | null) => void;
  onConvert: (id: string) => void;
  onShow: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  if (!candidates.length) return null;
  const metres = (value: number) => formatLength(value, i18n.language);
  return <Card testID="capture-wall-objects" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.wallObjects.title')}</Text>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.wallObjects.help')}</Text>
    {candidates.map((candidate) => {
      const selected = selectedId === candidate.id;
      const label = t('capture.openings.wallObjects.row', {
        name: candidate.name, width: metres(candidate.width), depth: metres(candidate.depth), height: metres(candidate.height),
      });
      const spoken = candidate.hidden ? `${label} · ${t('capture.openings.wallObjects.hidden')}` : label;
      return <View key={candidate.id} testID={`capture-wall-object-${candidate.id}`} style={{ gap: spacing[2] }}>
        <Button testID={`capture-wall-object-row-${candidate.id}`} block variant="secondary" disabled={disabled && !browsable}
          style={selected ? SELECTED_ROW : undefined} accessibilityState={{ selected }} accessibilityLabel={spoken}
          onPress={() => onSelect(selected ? null : candidate.id)}>{label}</Button>
        {candidate.hidden && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.wallObjects.hidden')}</Text>}
        {selected && (candidate.hidden
          ? <Button testID={`capture-wall-object-show-${candidate.id}`} block variant="secondary" disabled={disabled}
            onPress={() => onShow(candidate.id)}>{t('capture.openings.wallObjects.show')}</Button>
          : <Button testID={`capture-wall-object-convert-${candidate.id}`} block disabled={disabled}
            onPress={() => onConvert(candidate.id)}>{t('capture.openings.wallObjects.convert')}</Button>)}
        {reasons?.id === candidate.id && reasons.texts.map((text, i) => <Text key={`${i}-${text}`} testID={`capture-wall-object-reason-${i}`}
          maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{text}</Text>)}
      </View>;
    })}
  </Card>;
}
