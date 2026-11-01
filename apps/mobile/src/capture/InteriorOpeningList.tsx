import type { StructureIssue, StructureOpeningIssue } from '@keyif/scene-engine';
import { effectiveOpeningKind, type OpeningKind, type OpeningType, type RoomStructure, type StructureOpening } from '@keyif/scene-schema';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatLength } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Button, Card, Chip, ChipRow } from '../ui';
import { useAnnouncement } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { OPENING_KINDS } from './openingEdits';

interface InteriorOpening {
  structureId: string;
  type: OpeningType;
  kind?: OpeningKind | null;
  width: number;
  offset: number;
}

/**
 * P3-2g §6.3: the read-only "Openings in interior walls" section under the outer list of the single-room capture
 * review. Hosts are numbered in `structures` order among those that carry an opening; rows are plain text (editing is
 * in the web editor). The plan stays hidden from VoiceOver, so these rows are its accessible path. The home review
 * uses `InteriorWallList` (P3-2g-f).
 */
export function InteriorOpeningList({ structures, structureOpenings }: {
  structures: readonly { id: string }[];
  structureOpenings: readonly InteriorOpening[] | undefined;
}) {
  const { t, i18n } = useTranslation();
  const hosts = structures.filter((structure) => structureOpenings?.some((opening) => opening.structureId === structure.id));
  const rows = hosts.flatMap((host, n) => (structureOpenings ?? []).filter((opening) => opening.structureId === host.id)
    .sort((a, b) => a.offset - b.offset)
    .map((opening) => t('capture.openings.interiorRow', {
      kind: t(`capture.openings.kinds.${effectiveOpeningKind(opening)}`),
      width: t('configurator.metres', { value: formatLength(opening.width, i18n.language) }),
      n: n + 1,
    })));
  if (!rows.length) return null;
  return <Card testID="capture-interior-openings" style={{ gap: spacing[2] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.openings.interiorTitle')}</Text>
    {rows.map((row, i) => <Text key={i} testID={`capture-interior-opening-${i}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{row}</Text>)}
    <Text testID="capture-interior-openings-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.interiorNote')}</Text>
  </Card>;
}

const SELECTED_ROW = { borderColor: colors.copper[600], borderWidth: 2 } as const;
/** One text per code: a wall that blocks two doors gives two equal issues. */
const uniqueCodes = <T extends { code: string }>(issues: readonly T[]): T[] =>
  issues.filter((issue, i) => issues.findIndex((other) => other.code === issue.code) === i);

/**
 * P3-2g-f §3/§4: "İç duvarlar" of the home review's openings sheet. One row per WALL structure ("İ1 · 2,73 m ·
 * 3 açıklık"), its openings indented beneath it. A tapped wall row is selected (the plan highlights it) and offers
 * "Bu iç duvar değil (kaldır)"; a tapped opening row offers the kind chips and "Kaldır". Every edit changes the sheet's
 * draft only; Save sends it. `numbers` are computed when the room loads, so they stay while the sheet is open; they are
 * recomputed from the saved room after a successful Save (and after a reload), so they may shift then.
 */
export function InteriorWallList({
  structures, structureOpenings, numbers, selectedWallId, selectedOpeningId, disabled, browsable = false, status = '',
  wallIssues = [], openingIssues = [], onSelectWall, onSelectOpening, onRemoveWall, onRemoveOpening, onKind,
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
      return <View key={wall.id} testID={`capture-interior-wall-${n}`} style={{ gap: spacing[2] }}>
        <Button testID={`capture-interior-wall-row-${n}`} block variant="secondary" disabled={!selectable} style={selected ? SELECTED_ROW : undefined}
          accessibilityState={{ selected }}
          accessibilityLabel={t('capture.openings.interiorWallSpoken', { n, length: formatLength(wall.width, i18n.language), count: openings.length })}
          onPress={() => onSelectWall(selected ? null : wall.id)}>
          {t('capture.openings.interiorWallRow', { n, length: metres(wall.width), count: openings.length })}
        </Button>
        {selected && <Button testID={`capture-interior-wall-remove-${n}`} block variant="dangerOutline" disabled={disabled}
          onPress={() => onRemoveWall(wall.id)}>{t('capture.openings.interiorWallRemove')}</Button>}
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
                {OPENING_KINDS.map((value) => <Chip key={value} testID={`capture-interior-opening-kind-${value}`} active={kind === value} disabled={disabled}
                  onPress={() => onKind(opening.id, value)}>{t(`capture.openings.kinds.${value}`)}</Chip>)}
              </ChipRow>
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
