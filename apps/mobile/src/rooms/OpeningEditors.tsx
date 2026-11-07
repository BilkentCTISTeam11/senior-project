import { wallsOf } from '@keyif/scene-engine';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '../theme';
import { Button, Card, Field } from '../ui';
import { formatLength, parseLength, SWINGS } from './configurator';
import { MAX_FONT_SCALE } from '../ui/fontScale';

export function LengthField({ label, value, onChange, testID }: { label: string; value: number; onChange: (value: number) => void; testID?: string }) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState(() => formatLength(value, i18n.language));
  return <Field maxFontSizeMultiplier={MAX_FONT_SCALE} label={label} testID={testID} keyboardType="decimal-pad" value={text} hint={t('configurator.metres', { value: formatLength(value, i18n.language) })}
    onChangeText={(next) => { setText(next); onChange(parseLength(next, i18n.language)); }}
    onBlur={() => { if (Number.isFinite(value)) setText(formatLength(value, i18n.language)); }} />;
}

export function Choice({ label, value, options, onSelect, testID }: { label: string; value: string; options: { value: string; label: string }[]; onSelect: (value: string) => void; testID?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 4 }}><Text style={{ color: colors.ink[700] }}>{label}</Text>
    <Button testID={testID} variant="secondary" block accessibilityLabel={`${value}, ${label}`} onPress={() => setOpen(true)}>{value}</Button>
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: '#0008' }}><Card accessibilityViewIsModal style={{ maxHeight: '80%', gap: 12 }}>
        <Text accessibilityRole="header">{label}</Text><ScrollView>{options.map((option) => <Button key={option.value} variant="ghost" block onPress={() => { onSelect(option.value); setOpen(false); }}>{option.label}</Button>)}</ScrollView>
        <Button variant="secondary" block onPress={() => setOpen(false)}>{t('common.cancel')}</Button>
      </Card></View>
    </Modal>
  </View>;
}

export function OpeningEditors({ polygon, openings, onChange, errors }: { polygon: Vec2[]; openings: RoomOpening[]; onChange: (openings: RoomOpening[]) => void; errors: string[] }) {
  const { t } = useTranslation();
  const walls = wallsOf(polygon);
  const update = (id: string, patch: Partial<RoomOpening>) => onChange(openings.map((o) => o.id === id ? { ...o, ...patch } : o));
  return <View style={{ gap: 16 }}>{openings.map((opening, index) => <Card key={opening.id} style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={{ color: colors.ink[950], fontWeight: '600' }}>{t(`configurator.${opening.type}`)} {index + 1}</Text>
    {errors.includes(opening.id) && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{t('configurator.openingInvalid')}</Text>}
    <Choice label={t('configurator.wall')} value={t('configurator.wallNumber', { number: opening.wallIndex + 1 })} options={walls.map((wall) => ({ value: String(wall.index), label: t('configurator.wallNumber', { number: wall.index + 1 }) }))} onSelect={(wall) => update(opening.id, { wallIndex: Number(wall), offset: 0 })} />
    <LengthField label={t('configurator.openingWidth')} value={opening.width} onChange={(width) => update(opening.id, { width })} />
    <LengthField label={t('configurator.openingHeight')} value={opening.height} onChange={(height) => update(opening.id, { height })} />
    <LengthField key={`offset-${opening.wallIndex}`} label={t('configurator.offset')} value={opening.offset} onChange={(offset) => update(opening.id, { offset })} />
    {/* A plain OPENING (AI drafts, captures) has no leaf to swing but may sit above the floor (a pass-through). */}
    {opening.type !== 'DOOR' && <LengthField label={t('configurator.sill')} value={opening.sillHeight} onChange={(sillHeight) => update(opening.id, { sillHeight })} />}
    {opening.type === 'DOOR' && <Choice label={t('configurator.swing')} value={t(`configurator.swings.${opening.swing}`)} options={SWINGS.map((swing) => ({ value: swing, label: t(`configurator.swings.${swing}`) }))} onSelect={(swing) => update(opening.id, { swing: swing as RoomOpening['swing'] })} />}
    <Button variant="ghost" accessibilityLabel={t('configurator.removeOpening', { number: index + 1 })} onPress={() => onChange(openings.filter((o) => o.id !== opening.id))}>{t('configurator.remove')}</Button>
  </Card>)}</View>;
}
