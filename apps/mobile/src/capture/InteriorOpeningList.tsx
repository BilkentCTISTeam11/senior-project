import { effectiveOpeningKind, type OpeningKind, type OpeningType } from '@keyif/scene-schema';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatLength } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';

interface InteriorOpening {
  structureId: string;
  type: OpeningType;
  kind?: OpeningKind | null;
  width: number;
  offset: number;
}

/**
 * P3-2g §6.3: the read-only "Openings in interior walls" section under the outer list, in both reviews. Hosts are
 * numbered in `structures` order among those that carry an opening; rows are plain text (editing is in the web editor,
 * 2g-f adds remove and kind here). The plan stays hidden from VoiceOver, so these rows are its accessible path.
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
