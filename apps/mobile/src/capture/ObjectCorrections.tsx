import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  captureKeyLabel, captureParentKey, getCaptureKeyDef, retypeCandidates,
  roomPlanBaseKey, searchCaptureKeys, toCaptureKey,
} from '@keyif/scene-schema';
import { formatLength } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Card } from '../ui';
import { announce } from '../ui/announceError';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { captureCategoryName, captureLocale } from './captureCategoryName';
import { LengthField } from '../rooms/OpeningEditors';
import { ColorSwatch } from './RoomColorsCard';
import { colorName } from './colors';
import { applyObjectCorrection, removeObject } from './store';
import type { CaptureAttributes, CaptureMeta, CaptureRoomInput } from './types';

const buildingParts = [
  'structure.wall', 'structure.half_wall', 'structure.column', 'structure.bulkhead',
  'structure.beam', 'structure.stairs', 'structure.step', 'utilities.duct_box',
];
function pickable(key: string): boolean {
  const def = getCaptureKeyDef(key);
  return key !== 'unknown' && def?.key === key && def.role !== 'opening' && def.role !== 'surface';
}
type CaptureObject = CaptureRoomInput['capturedObjects'][number];
function objectName(object: CaptureObject, attrs?: CaptureAttributes): string {
  return captureCategoryName(object.category, attrs, captureLocale(), object.rawCategory)
    ?? object.rawCategory ?? object.category;
}

/** Local rows keep multi-line labels and badges readable with the review's font cap. */
function ObjectRow({ label, colorHex, testID, disabled = false, selected, checked, onPress }: {
  label: string; colorHex?: string; testID?: string; disabled?: boolean;
  selected?: boolean; checked?: boolean; onPress: () => void;
}) {
  return <Pressable testID={testID} accessibilityRole={checked === undefined ? 'button' : 'checkbox'}
    accessibilityLabel={label} accessibilityState={{ disabled, ...(selected === undefined ? {} : { selected }), ...(checked === undefined ? {} : { checked }) }}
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

interface Props {
  input: CaptureRoomInput;
  meta: CaptureMeta | null;
  edited: boolean[];
  typeConfirmed: boolean[];
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number | null) => void;
}
export function ObjectCorrections({ input, meta, edited, typeConfirmed, disabled, selected, onSelect }: Props) {
  const { t, i18n } = useTranslation();
  return <Card testID="capture-objects" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.title')}</Text>
    {input.capturedObjects.map((object, index) => {
      const name = objectName(object, edited[index] ? undefined : meta?.objects[index]?.attributes);
      const size = t('capture.objects.size', {
        width: formatLength(object.width, i18n.language), depth: formatLength(object.depth, i18n.language), height: formatLength(object.height, i18n.language),
      });
      const row = t('capture.objects.row', { name, size });
      const badges = [object.source === 'MANUAL' ? t('capture.objects.manual') : '', edited[index] ? t('capture.objects.edited') : '', !typeConfirmed[index] && meta?.objects[index]?.classification?.confidence === 'low' ? t('capture.objects.check') : '', !object.visible ? t('capture.objects.hidden') : ''].filter(Boolean);
      return <ObjectRow key={index} testID={`capture-object-${index}`} colorHex={object.colorHex} label={[object.colorHex ? t(`capture.colors.names.${colorName(object.colorHex)}`) : '', row, ...badges].filter(Boolean).join(' · ')} disabled={disabled} onPress={() => onSelect(index)} />;
    })}
    {selected !== null && input.capturedObjects[selected] && <ObjectEditor key={selected} index={selected}
      original={input.capturedObjects[selected]!} attrs={meta?.objects[selected]?.attributes}
      needsConfirm={!typeConfirmed[selected] && meta?.objects[selected]?.classification?.confidence === 'low'}
      disabled={disabled} onClose={() => onSelect(null)} />}
  </Card>;
}

function ObjectEditor({ index, original, attrs, needsConfirm, disabled, onClose }: {
  index: number; original: CaptureObject; attrs?: CaptureAttributes; needsConfirm: boolean; disabled: boolean; onClose: () => void;
}) {
  const { t } = useTranslation();
  const locale = captureLocale();
  const currentKey = original.category;
  const candidateKey = toCaptureKey(currentKey, attrs, original.rawCategory);
  const manual = original.source === 'MANUAL';
  const [draft, setDraft] = useState({ category: currentKey, visible: original.visible, ...(manual ? { width: original.width, depth: original.depth, height: original.height } : {}) });
  const [query, setQuery] = useState('');
  const eligible = (key: string) => key !== currentKey && pickable(key) && (!manual || !original.anchor || !!getCaptureKeyDef(key)?.allowedAnchors.includes(original.anchor));
  const suggestions = retypeCandidates(candidateKey, locale).filter(eligible).slice(0, 8);
  const parent = captureParentKey(candidateKey);
  if (parent && eligible(parent) && !suggestions.includes(parent)) suggestions.push(parent);
  const search = query.trim() ? searchCaptureKeys(query, locale).filter(eligible).slice(0, 20) : [];
  const scannedKey = original.rawCategory === undefined ? undefined : roomPlanBaseKey(original.rawCategory, attrs);
  const options = (keys: string[], section: 'suggest' | 'structure' | 'search') => keys.map((key) =>
    <ObjectRow key={key} testID={`capture-object-option-${section}-${key}`} label={captureKeyLabel(key, locale)}
      selected={draft.category === key} disabled={disabled} onPress={() => setDraft((value) => ({ ...value, category: key }))} />);
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <KeyboardAvoidingView testID="capture-object-keyboard" behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim }}>
      <View testID="capture-object-modal"
        style={{ maxHeight: '60%', backgroundColor: colors.white, padding: spacing[4], paddingBottom: spacing[8] }}>
        <ScrollView testID="capture-object-scroll" style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{objectName(original, attrs)}</Text>
          {original.colorHex && <ColorSwatch hex={original.colorHex} label={t('capture.colors.color')} />}
          {manual && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.manual')}</Text>}
          {manual && (['width', 'depth', 'height'] as const).map((field) => <LengthField key={field} testID={`capture-object-${field}`} label={t(`capture.objects.${field}`)} value={draft[field]!} onChange={(value) => setDraft((current) => ({ ...current, [field]: value }))} />)}
          {needsConfirm && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.suggested')}</Text>}
          <ObjectRow testID="capture-object-current" label={objectName(original, attrs)} selected={draft.category === currentKey}
            disabled={disabled} onPress={() => setDraft((value) => ({ ...value, category: currentKey }))} />
          <ObjectRow testID="capture-object-visible" label={t('capture.objects.show')} checked={draft.visible} disabled={disabled}
            onPress={() => setDraft((value) => ({ ...value, visible: !value.visible }))} />
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.suggestions')}</Text>
          {options(suggestions, 'suggest')}
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.structures')}</Text>
          {options(buildingParts.filter(eligible), 'structure')}
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.search')}</Text>
          <TextInput testID="capture-object-search" accessibilityLabel={t('capture.objects.search')}
            maxFontSizeMultiplier={MAX_FONT_SCALE} value={query} onChangeText={setQuery} editable={!disabled}
            autoCorrect={false} autoCapitalize="none" style={{ minHeight: 44, borderWidth: 1, borderColor: colors.ink[500], padding: spacing[3] }} />
          {options(search, 'search')}
          {scannedKey !== undefined && draft.category !== scannedKey && <ObjectRow testID="capture-object-restore"
            label={t('capture.objects.restore')} disabled={disabled} onPress={() => setDraft((value) => ({ ...value, category: scannedKey }))} />}
        </ScrollView>
        <View testID="capture-object-footer" style={{ gap: spacing[3], paddingTop: spacing[3] }}>
          {needsConfirm && draft.category === currentKey && <ObjectRow testID="capture-object-confirm"
            label={t('capture.objects.confirm')} disabled={disabled} onPress={() => {
              if (applyObjectCorrection(index, { ...draft, confirm: true }) !== false) onClose();
            }} />}
          {manual && <ObjectRow testID="capture-object-remove" label={t('capture.objects.remove')} disabled={disabled} onPress={() => {
            // Clear the screen's selected index when splicing so it cannot point to the next object.
            if (removeObject(index)) onClose();
          }} />}
          <ObjectRow testID="capture-object-done" label={t('capture.native.done')} disabled={disabled} onPress={() => {
            const result = applyObjectCorrection(index, draft);
            if (result !== false) {
              if (result === 'changed' && original.category !== draft.category) announce(t('capture.objects.changed', { name: captureKeyLabel(draft.category, locale) }));
              onClose();
            }
          }} />
          <ObjectRow testID="capture-object-cancel" label={t('common.cancel')} onPress={onClose} />
        </View>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}
