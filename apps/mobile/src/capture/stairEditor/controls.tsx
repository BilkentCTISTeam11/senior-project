import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { InputAccessoryView, Keyboard, Platform, Pressable, Switch, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { Button } from '../../ui';
import { announce } from '../../ui/announce';
import { formatTyped, resolveTyped } from './typedValue';
import { Drawing, type DrawingId } from './drawings';

/** The picture card of a drawing id: `homes.stairs.editor.card.<id>.name` / `.hint` (same keys as the web). */
export function cardOf(t: (key: string) => string, id: DrawingId): { art: DrawingId; label: string; hint: string } {
  return { art: id, label: t(`homes.stairs.editor.card.${id}.name`), hint: t(`homes.stairs.editor.card.${id}.hint`) };
}

/** True while the stair is read-only (newer version / invalid params): every control below is disabled. */
export const StairDisabledContext = createContext(false);

export const EPS = 1e-9;
export const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** What a stepper needs to take a typed value (P3-6j): the value, its limits and step in the model unit, and the unit shown. */
export type StepperUnit = 'cm' | 'deg' | 'count';
export interface StepperEntry {
  value: number; min: number; max: number; step: number;
  /** `cm`: the model is in metres; `deg` and `count`: shown as they are. */
  unit: StepperUnit;
  /** The same handler the − / + buttons end up in, given the new value in the model unit. */
  apply: (value: number) => void;
}
export const entryOf = (unit: StepperUnit, value: number, min: number, max: number, step: number, apply: (value: number) => void): StepperEntry => ({ unit, value, min, max, step, apply });

/** `nativeID` of the keyboard accessory bar with a Done button (iOS): the decimal pad has no Done key of its own. */
export const KEYBOARD_DONE_ID = 'stair-keyboard-done-bar';
/**
 * `onPressIn` for the editor's action buttons (Save, Cancel, Delete): the press blurs a focused number field, whose blur applies the
 * typed value, before `onPress` reads the draft. (A tap does not blur a field on its own: the scroll view keeps taps on buttons.)
 */
export const dismissKeyboardOnPressIn = () => { Keyboard.dismiss(); };

/** The bar above the iOS decimal pad with a Done button (rendered once in the editor; every number field points at it). */
export function StairKeyboardDone() {
  const { t } = useTranslation();
  if (Platform.OS !== 'ios') return null;
  return <InputAccessoryView nativeID={KEYBOARD_DONE_ID}>
    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', padding: spacing[1], backgroundColor: colors.ink[50], borderTopWidth: 1, borderTopColor: colors.ink[200] }}>
      <Button testID="stair-keyboard-done" size="sm" variant="ghost" onPress={() => Keyboard.dismiss()}>{t('capture.home.review.done')}</Button>
    </View>
  </InputAccessoryView>;
}

const FIELD_HEIGHT = 44;
const scaleOf = (unit: StepperUnit) => (unit === 'cm' ? 100 : 1);
const shownOf = (value: number, unit: StepperUnit) => Number((value * scaleOf(unit)).toFixed(3));

/**
 * `help` is a key under `homes.stairs.editor.help`: a "?" button shows its one-sentence explanation under the stepper.
 * `entry` (P3-6j): a tap on the value opens a numeric field; Turkish comma and dot both work, the value is rounded to the step,
 * clamped to the limits (a line says which one applied) and applied through the same handler as the buttons.
 */
export function Stepper({ id, name, valueText, canDec, canInc, onDec, onInc, help, entry }: {
  id: string; name: string; valueText: string; canDec: boolean; canInc: boolean; onDec: () => void; onInc: () => void; help?: string; entry?: StepperEntry;
}) {
  const { t, i18n } = useTranslation();
  const [helpOpen, setHelpOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  /** The short line under the stepper: which limit applied, or that the entry was not a number. `value`: the stepper value it belongs to. */
  const [note, setNote] = useState<{ kind: 'limit' | 'invalid'; text: string; value: number } | null>(null);
  const settled = useRef(true);
  const ro = useContext(StairDisabledContext);
  const dec = canDec && !ro, inc = canInc && !ro;
  const comma = i18n.language === 'tr';
  const unitText = (n: number, unit: StepperUnit) => {
    const value = formatTyped(n, comma);
    return unit === 'cm' ? t('homes.stairs.editor.cm', { value }) : unit === 'deg' ? t('homes.stairs.editor.degrees', { value }) : value;
  };
  // The line goes when the value changes by any other means (a button, undo, a preset): it only describes the entry that set it.
  const current = entry?.value;
  const [seen, setSeen] = useState(current);
  if (seen !== current) {
    setSeen(current);
    if (note && current !== undefined && Math.abs(current - note.value) > EPS) setNote(null);
  }
  const open = () => {
    if (!entry || ro) return;
    settled.current = false;
    setNote(null);
    setText(formatTyped(shownOf(entry.value, entry.unit), comma));
    setEditing(true);
  };
  /** Submit and blur apply the entry (once); an empty one restores the previous value, an unparsable one too and says so. */
  const finish = () => {
    if (settled.current || !entry) return;
    settled.current = true;
    setEditing(false);
    const scale = scaleOf(entry.unit);
    const result = resolveTyped(text, { min: shownOf(entry.min, entry.unit), max: shownOf(entry.max, entry.unit), step: shownOf(entry.step, entry.unit) });
    if (!result.ok) {
      if (text.trim() === '') { setNote(null); return; }
      const line = t('homes.stairs.editor.invalidValue', { defaultValue: 'Geçersiz değer' });
      setNote({ kind: 'invalid', text: line, value: entry.value });
      announce(line);
      return;
    }
    if (result.limit) {
      const bound = result.limit === 'min' ? shownOf(entry.min, entry.unit) : shownOf(entry.max, entry.unit);
      const line = t(result.limit === 'min' ? 'homes.stairs.editor.limitMin' : 'homes.stairs.editor.limitMax', { value: unitText(bound, entry.unit), defaultValue: result.limit === 'min' ? 'En az {{value}}' : 'En çok {{value}}' });
      setNote({ kind: 'limit', text: line, value: round3(result.value / scale) });
      announce(line);
    } else setNote(null);
    const next = round3(result.value / scale);
    if (Math.abs(next - entry.value) > EPS) entry.apply(next);
  };
  /** A button press cancels an open field (the buttons step from the stored value) and clears the limit line. */
  const stepWith = (change: () => void) => () => { settled.current = true; setEditing(false); setNote(null); change(); };
  return <View testID={`stair-stepper-${id}`} style={{ gap: spacing[1] }}>
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[950] }}>{name}</Text>
    <Button testID={`stair-${id}-dec`} size="sm" variant="secondary" disabled={!dec} accessibilityLabel={t('homes.stairs.editor.decrease', { name })} onPress={stepWith(onDec)}>−</Button>
    {editing
      ? <TextInput testID={`stair-${id}-input`} accessibilityLabel={name} accessibilityValue={{ text: valueText }} value={text} onChangeText={setText} keyboardType="decimal-pad" returnKeyType="done" inputAccessoryViewID={KEYBOARD_DONE_ID}
        autoFocus selectTextOnFocus maxLength={8} onSubmitEditing={finish} onBlur={finish} maxFontSizeMultiplier={MAX_FONT_SCALE}
        style={{ minWidth: 72, minHeight: FIELD_HEIGHT, textAlign: 'center', color: colors.ink[950], fontWeight: typography.weights.semibold, borderWidth: 2, borderColor: colors.copper[600], borderRadius: radii.md, backgroundColor: colors.white, paddingHorizontal: spacing[2] }} />
      : <Pressable testID={`stair-${id}-value-press`} disabled={!entry || ro} accessible={false} onPress={open} style={{ minWidth: 64, minHeight: FIELD_HEIGHT, alignItems: 'center', justifyContent: 'center' }}>
        <Text testID={`stair-${id}-value`} accessible accessibilityRole="adjustable" accessibilityLabel={name} accessibilityValue={{ text: valueText }}
          accessibilityHint={entry && !ro ? t('homes.stairs.editor.typeHint', { defaultValue: 'Değeri yazmak için dokunun' }) : undefined}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'increment' && inc) stepWith(onInc)();
            if (event.nativeEvent.actionName === 'decrement' && dec) stepWith(onDec)();
          }}
          maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ minWidth: 64, textAlign: 'center', color: colors.ink[950], fontWeight: typography.weights.semibold }}>{valueText}</Text>
      </Pressable>}
    <Button testID={`stair-${id}-inc`} size="sm" variant="secondary" disabled={!inc} accessibilityLabel={t('homes.stairs.editor.increase', { name })} onPress={stepWith(onInc)}>+</Button>
    {!!help && <Pressable testID={`stair-help-${id}`} accessibilityRole="button" accessibilityLabel={t('homes.stairs.editor.helpLabel', { label: name })} accessibilityState={{ expanded: helpOpen }}
      hitSlop={0} onPress={() => setHelpOpen((v) => !v)} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: colors.ink[700], fontWeight: typography.weights.semibold }}>?</Text>
    </Pressable>}
  </View>
  {!!note && <Text testID={`stair-${id}-${note.kind}`} accessibilityRole="text" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}
    style={{ color: colors.ink[700], fontSize: typography.sizes[14], textAlign: 'right' }}>{note.text}</Text>}
  {!!help && helpOpen && <Text testID={`stair-help-text-${id}`} accessibilityRole="text" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}
    style={{ color: colors.ink[700], fontSize: typography.sizes[14], padding: spacing[2], borderRadius: radii.md, backgroundColor: colors.white }}>{t(`homes.stairs.editor.help.${help}`)}</Text>}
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

/**
 * A picture card (P3-6g): drawing, plain name and one line; a radio of at least 44 pt. `picture` (P3-6h) replaces the
 * small in-house drawing with an explanatory picture, given the ink colour of the card's state.
 */
export type CardPicture = (color: string) => ReactNode;
export function Card({ testID, label, hint, art, picture, checked, disabled, onPress }: {
  testID: string; label: string; hint?: string; art?: DrawingId; picture?: CardPicture; checked: boolean; disabled?: boolean; onPress: () => void;
}) {
  const ro = useContext(StairDisabledContext);
  const off = !!disabled || ro;
  return <Pressable testID={testID} accessibilityRole="radio" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ checked, disabled: off }} disabled={off} onPress={onPress}
    style={({ pressed }) => ({ minHeight: 44, alignItems: 'center', gap: spacing[1], padding: spacing[2], borderRadius: radii.md, borderWidth: checked ? 2 : 1,
      borderColor: checked ? colors.copper[600] : colors.ink[200], backgroundColor: checked ? colors.copper[100] : colors.white, opacity: off ? 0.55 : pressed ? 0.75 : 1 })}>
    {picture ? picture(checked ? colors.copper[600] : colors.ink[700]) : art ? <Drawing id={art} color={checked ? colors.copper[600] : colors.ink[700]} /> : null}
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold, textAlign: 'center' }}>{label}</Text>
    {!!hint && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14], textAlign: 'center' }}>{hint}</Text>}
  </Pressable>;
}

/** A radio group: one row of equal-width options (wrapping on narrow screens); options with `art` or `picture` become picture cards. */
export function Choice<T extends string>({ id, label, value, options, onPick, disabled }: {
  id: string; label: string; value: T; options: { value: T; label: string; disabled?: boolean; hint?: string; art?: DrawingId; picture?: CardPicture }[]; onPick: (v: T) => void; disabled?: boolean;
}) {
  return <View testID={`stair-${id}`} accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: spacing[2] }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{label}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {options.map((o) => <View key={o.value} style={{ flexGrow: 1, flexBasis: o.art || o.picture ? '45%' : '30%' }}>
        {o.art || o.picture
          ? <Card testID={`stair-${id}-${o.value}`} label={o.label} hint={o.hint} art={o.art} picture={o.picture} checked={value === o.value} disabled={disabled || o.disabled} onPress={() => onPick(o.value)} />
          : <Radio testID={`stair-${id}-${o.value}`} label={o.label} checked={value === o.value} disabled={disabled || o.disabled} hint={o.hint} onPress={() => onPick(o.value)} />}
      </View>)}
    </View>
  </View>;
}

export function SwitchRow({ id, label, value, onChange, disabled, hint }: { id: string; label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  const ro = useContext(StairDisabledContext);
  const off = !!disabled || ro;
  const row = <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[950] }}>{label}</Text>
    <Switch testID={`stair-${id}`} accessibilityLabel={label} accessibilityRole="switch" accessibilityState={{ checked: value, disabled: off }} value={value} disabled={off} onValueChange={onChange} />
  </View>;
  if (!hint) return row;
  return <View style={{ gap: spacing[1] }}>{row}<Text testID={`stair-${id}-hint`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{hint}</Text></View>;
}

export function SectionBox({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <View testID={id} style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{title}</Text>
    {children}
  </View>;
}
