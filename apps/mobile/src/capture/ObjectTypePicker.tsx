import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { captureKeyLabel, captureParentKey, effectiveAnchor, getCaptureKeyDef, retypeCandidates, roomPlanBaseKey, searchCaptureKeys, toCaptureKey } from '@keyif/scene-schema';
import { colors, spacing } from '../theme';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { ColorSwatch } from './RoomColorsCard';
import { captureLocale } from './captureCategoryName';
import { isPlacedCaptureObject } from './objectSource';
import type { CaptureAttributes, CaptureRoomInput } from './types';

const buildingParts = [
  'structure.wall', 'structure.half_wall', 'structure.column', 'structure.bulkhead',
  'structure.beam', 'structure.stairs', 'structure.step', 'utilities.duct_box',
];
function pickable(key: string): boolean {
  const def = getCaptureKeyDef(key);
  return key !== 'unknown' && def?.key === key && def.role !== 'opening' && def.role !== 'surface';
}
/** Local rows keep multi-line labels and badges readable with the review's font cap. */
export function ObjectRow({ label, accessibilityLabel = label, colorHex, testID, disabled = false, selected, checked, onPress }: {
  label: string; accessibilityLabel?: string; colorHex?: string; testID?: string; disabled?: boolean;
  selected?: boolean; checked?: boolean; onPress: () => void;
}) {
  return <Pressable testID={testID} accessibilityRole={checked === undefined ? 'button' : 'checkbox'}
    accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, ...(selected === undefined ? {} : { selected }), ...(checked === undefined ? {} : { checked }) }}
    aria-checked={checked} disabled={disabled} onPress={() => { if (!disabled) onPress(); }}
    style={{ minHeight: 44, minWidth: 44, padding: spacing[3], borderWidth: 1, borderRadius: 8,
      borderColor: selected || checked ? colors.copper[600] : colors.ink[200], opacity: disabled ? 0.6 : 1,
      flexDirection: checked === undefined ? 'column' : 'row', alignItems: checked === undefined ? 'stretch' : 'center', gap: spacing[2] }}>
    {checked !== undefined && <View accessible={false} style={{ width: 24, height: 24, borderWidth: 2,
      borderColor: colors.ink[700], alignItems: 'center', justifyContent: 'center' }}>
      {checked && <Text accessible={false} maxFontSizeMultiplier={MAX_FONT_SCALE}>✓</Text>}
    </View>}
    <View style={{ flexDirection: 'row', gap: spacing[2], alignItems: 'center' }}>
      {colorHex && <ColorSwatch hex={colorHex} accessible={false} />}
      <Text accessible={false} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flexShrink: 1 }}>{label}</Text>
    </View>
  </Pressable>;
}


/** The same registry-backed type choices before and after saving a capture. */
export function ObjectTypePicker({ original, attrs, category, disabled, onChange, allowUnknownRestore = false }: {
  original: CaptureRoomInput['capturedObjects'][number]; attrs?: CaptureAttributes;
  category: string; allowUnknownRestore?: boolean; disabled: boolean; onChange: (category: string) => void;
}) {
  const { t } = useTranslation();
  const locale = captureLocale();
  const [query, setQuery] = useState('');
  const candidateKey = toCaptureKey(original.category, attrs, original.rawCategory);
  const anchorAllowed = (key: string) => !isPlacedCaptureObject(original) || !!getCaptureKeyDef(key)?.allowedAnchors.includes(effectiveAnchor(original));
  const eligible = (key: string) => key !== original.category && pickable(key)
    && anchorAllowed(key);
  const suggestions = retypeCandidates(candidateKey, locale).filter(eligible).slice(0, 8);
  const parent = captureParentKey(candidateKey);
  if (parent && eligible(parent) && !suggestions.includes(parent)) suggestions.push(parent);
  const search = query.trim() ? searchCaptureKeys(query, locale).filter(eligible).slice(0, 20) : [];
  const scannedKey = original.rawCategory === undefined ? undefined : roomPlanBaseKey(original.rawCategory, attrs);
  const options = (keys: string[], section: 'suggest' | 'structure' | 'search') => keys.map((key) =>
    <ObjectRow key={key} testID={`capture-object-option-${section}-${key}`} label={captureKeyLabel(key, locale)}
      selected={category === key} disabled={disabled} onPress={() => onChange(key)} />);
  return <>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.suggestions')}</Text>
    {options(suggestions, 'suggest')}
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.structures')}</Text>
    {options(buildingParts.filter(eligible), 'structure')}
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.search')}</Text>
    <TextInput testID="capture-object-search" accessibilityLabel={t('capture.objects.search')}
      maxFontSizeMultiplier={MAX_FONT_SCALE} value={query} onChangeText={setQuery} editable={!disabled}
      autoCorrect={false} autoCapitalize="none" style={{ minHeight: 44, borderWidth: 1, borderColor: colors.ink[500], padding: spacing[3] }} />
    {options(search, 'search')}
    {scannedKey !== undefined && anchorAllowed(scannedKey) && (pickable(scannedKey) || allowUnknownRestore && scannedKey === 'unknown') && category !== scannedKey && <ObjectRow testID="capture-object-restore"
      label={t('capture.objects.restore')} disabled={disabled} onPress={() => onChange(scannedKey)} />}
  </>;
}
