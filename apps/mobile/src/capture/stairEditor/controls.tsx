import { createContext, useContext, type ReactNode } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { Button } from '../../ui';

/** True while the stair is read-only (newer version / invalid params): every control below is disabled. */
export const StairDisabledContext = createContext(false);

export const EPS = 1e-9;
export const round3 = (v: number) => Math.round(v * 1000) / 1000;

export function Stepper({ id, name, valueText, canDec, canInc, onDec, onInc }: {
  id: string; name: string; valueText: string; canDec: boolean; canInc: boolean; onDec: () => void; onInc: () => void;
}) {
  const { t } = useTranslation();
  const ro = useContext(StairDisabledContext);
  const dec = canDec && !ro, inc = canInc && !ro;
  return <View testID={`stair-stepper-${id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[950] }}>{name}</Text>
    <Button testID={`stair-${id}-dec`} size="sm" variant="secondary" disabled={!dec} accessibilityLabel={t('homes.stairs.editor.decrease', { name })} onPress={onDec}>−</Button>
    <Text testID={`stair-${id}-value`} accessible accessibilityRole="adjustable" accessibilityLabel={name} accessibilityValue={{ text: valueText }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment' && inc) onInc();
        if (event.nativeEvent.actionName === 'decrement' && dec) onDec();
      }}
      maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ minWidth: 64, textAlign: 'center', color: colors.ink[950], fontWeight: typography.weights.semibold }}>{valueText}</Text>
    <Button testID={`stair-${id}-inc`} size="sm" variant="secondary" disabled={!inc} accessibilityLabel={t('homes.stairs.editor.increase', { name })} onPress={onInc}>+</Button>
  </View>;
}

export function Radio({ testID, label, checked, disabled, onPress, hint }: {
  testID: string; label: string; checked: boolean; disabled?: boolean; onPress: () => void; hint?: string;
}) {
  const ro = useContext(StairDisabledContext);
  const off = !!disabled || ro;
  return <Pressable testID={testID} accessibilityRole="radio" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ checked, disabled: off }} disabled={off} onPress={onPress}
    style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing[3], borderRadius: radii.md, borderWidth: checked ? 2 : 1,
      borderColor: checked ? colors.copper[600] : colors.ink[200], backgroundColor: colors.white, opacity: off ? 0.55 : pressed ? 0.75 : 1 })}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{label}</Text>
    {!!hint && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{hint}</Text>}
  </Pressable>;
}

/** A radio group: one row of equal-width options (wrapping on narrow screens). */
export function Choice<T extends string>({ id, label, value, options, onPick, disabled }: {
  id: string; label: string; value: T; options: { value: T; label: string; disabled?: boolean; hint?: string }[]; onPick: (v: T) => void; disabled?: boolean;
}) {
  return <View testID={`stair-${id}`} accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: spacing[2] }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{label}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {options.map((o) => <View key={o.value} style={{ flexGrow: 1, flexBasis: '30%' }}>
        <Radio testID={`stair-${id}-${o.value}`} label={o.label} checked={value === o.value} disabled={disabled || o.disabled} hint={o.hint} onPress={() => onPick(o.value)} />
      </View>)}
    </View>
  </View>;
}

export function SwitchRow({ id, label, value, onChange, disabled }: { id: string; label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const ro = useContext(StairDisabledContext);
  const off = !!disabled || ro;
  return <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[950] }}>{label}</Text>
    <Switch testID={`stair-${id}`} accessibilityLabel={label} accessibilityRole="switch" accessibilityState={{ checked: value, disabled: off }} value={value} disabled={off} onValueChange={onChange} />
  </View>;
}

export function SectionBox({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <View testID={id} style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{title}</Text>
    {children}
  </View>;
}
