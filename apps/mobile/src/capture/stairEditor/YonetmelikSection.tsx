import type { StairComplianceItem } from '@keyif/scene-engine';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { Button } from '../../ui';
import { SwitchRow } from './controls';

type Props = { items: StairComplianceItem[]; hasLift: boolean; onHasLift: (v: boolean) => void };

const cmText = (m: number) => String(Math.round(m * 1000) / 10);

/** Yönetmelik (collapsed by default): the lift toggle (not stored) and the regulation items with their status. */
export function YonetmelikSection({ items, hasLift, onHasLift }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const L = (k: string, o?: Record<string, unknown>) => t(`homes.stairs.editor.v2.yonetmelik.${k}`, o);
  const text = { color: colors.ink[950] } as const;
  return <View testID="stair-section-yonetmelik" style={{ gap: spacing[3] }}>
    <Button testID="stair-compliance-toggle" variant="secondary" block accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>{L(open ? 'hide' : 'show')}</Button>
    {open && <>
      <SwitchRow id="has-lift" label={L('hasLift')} value={hasLift} onChange={onHasLift} />
      {items.length === 0 && <Text testID="stair-compliance-empty" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('empty')}</Text>}
      {items.map((it, i) => <View key={`${it.code}-${i}`} testID={`stair-compliance-${it.code}`} style={{ gap: 2, padding: spacing[3], borderRadius: radii.md, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ ...text, fontWeight: typography.weights.semibold }}>{L(`items.${it.code}`)}</Text>
        <Text testID={`stair-compliance-${it.code}-status`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={text}>{L(`status.${it.status}`)}</Text>
        {it.value !== undefined && <Text testID={`stair-compliance-${it.code}-value`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={text}>
          {L(it.code === 'BLONDEL' ? 'valueBlondel' : 'value', { cm: cmText(it.value) })}
        </Text>}
        <Text testID={`stair-compliance-${it.code}-limit`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={text}>
          {L('limit', { limit: typeof it.limit === 'number' ? `${cmText(it.limit)} cm` : it.limit })}
        </Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('measuredAt', { at: it.measuredAt })}</Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{it.ref}{it.note ? ` · ${it.note}` : ''}</Text>
      </View>)}
      <Text testID="stair-compliance-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('note')}</Text>
    </>}
  </View>;
}
