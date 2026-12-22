import { commaNumber, homeAreaTable, homeSpaceVoids, type HomePlanInput } from '@keyif/scene-engine';
import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../theme';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { Card } from '../ui';
import type { HomeDetail } from './homeCapture.api';

// Engine column headings used by the phone rows: No, Oda, Net m², Net h (m), Not.
const COL_NO = 0, COL_NET = 4, COL_HEIGHT = 5, COL_NOTE = 8;

/**
 * P3-8c-1b: the net area table of the home on the phone, as `homeAreaTable` builds it: groups with subtotals, a row per room
 * (No, Oda, Net m², Net h, Not; rows wrap, so no horizontal scroll), the total and the §8 notice. Collapsed by default; no file export.
 */
export function HomeAreaTableCard({ home }: { home: HomeDetail }) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const [open, setOpen] = useState(false);
  // P3-6q: the gallery voids are derived once per version of the home (the table would derive them again on its own).
  const voids = useMemo(() => homeSpaceVoids(home as unknown as HomePlanInput), [home]);
  const table = useMemo(() => homeAreaTable(home as unknown as HomePlanInput, { voids, translate: english ? (key, values) => t(key, values) : undefined }), [english, t, home, voids]);
  const groups = table.groups.filter((g) => g.rows.length > 0);
  const num = (v: number | null) => (v === null ? '–' : english ? v.toFixed(2) : commaNumber(v, 2));
  const text = { maxFontSizeMultiplier: MAX_FONT_SCALE } as const;
  return <Card testID="home-area-table-card">
    <Pressable testID="home-area-table-toggle" accessibilityRole="button" accessibilityLabel={t('homes.areaTable.title')}
      accessibilityHint={t(open ? 'homes.areaTable.collapse' : 'homes.areaTable.expand')} accessibilityState={{ expanded: open }}
      onPress={() => setOpen((v) => !v)} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
      <Text accessibilityRole="header" {...text} style={{ flex: 1, color: colors.ink[950], fontSize: typography.sizes[17], fontWeight: typography.weights.semibold }}>{t('homes.areaTable.title')}</Text>
      {open ? <ChevronUp size={20} color={colors.ink[700]} /> : <ChevronDown size={20} color={colors.ink[700]} />}
    </Pressable>
    {open && <View testID="home-area-table" style={{ gap: spacing[3], marginTop: spacing[2] }}>
      <Text {...text} style={{ color: colors.ink[500] }}>{t('homes.areaTable.caption', { label: table.areaLabel })}</Text>
      {groups.map((g) => <View key={g.key} testID={`home-area-group-${g.key}`} style={{ gap: spacing[2] }}>
        <Text accessibilityRole="header" {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{g.title}</Text>
        {g.rows.map((r) => <View key={r.spaceId}>
          <View testID={`home-area-row-${r.spaceId}`} accessible
            accessibilityLabel={[`${table.columns[COL_NO]} ${r.number ?? '–'}`, r.name, `${table.columns[COL_NET]} ${num(r.netArea)}`, `${table.columns[COL_HEIGHT]} ${num(r.netHeight)}`, ...r.notes].join(', ')}
            style={{ gap: spacing[1], paddingVertical: spacing[1], borderTopWidth: 1, borderTopColor: colors.ink[200] }}>
            <Text {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold, flexShrink: 1 }}>{[r.number, r.name].filter(Boolean).join(' · ')}</Text>
            <Text {...text} style={{ color: colors.ink[700], flexShrink: 1 }}>{`${table.columns[COL_NET]}: ${num(r.netArea)} · ${table.columns[COL_HEIGHT]}: ${num(r.netHeight)}`}</Text>
            {r.notes.length > 0 && <Text {...text} style={{ color: colors.ink[500], flexShrink: 1 }}>{`${table.columns[COL_NOTE]}: ${r.notes.join('; ')}`}</Text>}
          </View>
          {/* P3-4: the zones of an open-plan room, informational: not counted, the room row above carries the area once. */}
          {(r.zoneRows ?? []).map((z, i) => <View key={`${r.spaceId}:${z.id}`} testID={`area-zone-${r.spaceId}-${i}`} accessible
            accessibilityLabel={`${z.name}, ${z.typeLabel}, ${table.columns[COL_NET]} ${num(z.area)}`} style={{ paddingLeft: spacing[4], paddingBottom: spacing[1] }}>
            <Text {...text} style={{ color: colors.ink[500], flexShrink: 1 }}>{`– ${z.name} · ${z.typeLabel} · ${num(z.area)} m²`}</Text>
          </View>)}
        </View>)}
        <Text testID={`home-area-subtotal-${g.key}`} {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.medium }}>
          {`${g.title} ${t('homes.areaTable.subtotal')}: ${num(g.subtotal)} m²`}
        </Text>
      </View>)}
      <Text testID="home-area-total" accessibilityRole="summary" {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{`${table.totalLabel}: ${num(table.total)} m²`}</Text>
      {table.notes.map((n) => <Text key={n} {...text} style={{ color: colors.ink[700] }}>{n}</Text>)}
      <Text testID="home-area-tolerance" {...text} style={{ color: colors.ink[500] }}>{table.toleranceNote}</Text>
      <Text testID="home-area-notice" {...text} style={{ color: colors.ink[700] }}>{table.notice}</Text>
    </View>}
  </Card>;
}
