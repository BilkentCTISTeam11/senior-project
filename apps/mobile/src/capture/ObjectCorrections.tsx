import { useEffect, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, findNodeHandle, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Eye } from 'lucide-react-native';
import type { TFunction } from 'i18next';
import { captureKeyLabel } from '@keyif/scene-schema';
import { formatLength } from '../rooms/configurator';
import { colors, spacing } from '../theme';
import { Button, Card } from '../ui';
import { announce } from '../ui/announceError';
import { announce as announceQueued } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { captureCategoryName, captureLocale } from './captureCategoryName';
import { LengthField } from '../rooms/OpeningEditors';
import { ObjectRow, ObjectTypePicker } from './ObjectTypePicker';
import { ColorSwatch } from './RoomColorsCard';
import { colorName } from './colors';
import { acceptSuggestions, applyObjectCorrection, isSuggestedObject, removeObject, suggestedObjectIndices } from './store';
import { isPlacedCaptureObject } from './objectSource';
import { numbered, PlanRow, spokenNumbered, type PlanRows } from './PlanRow';
import type { CaptureAttributes, CaptureMeta, CaptureRoomInput } from './types';

type CaptureObject = CaptureRoomInput['capturedObjects'][number];
function objectName(object: CaptureObject, attrs?: CaptureAttributes): string {
  return captureCategoryName(object.category, attrs, captureLocale(), object.rawCategory)
    ?? object.rawCategory ?? object.category;
}

interface Props {
  input: CaptureRoomInput;
  meta: CaptureMeta | null;
  edited: boolean[];
  typeConfirmed: boolean[];
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number | null) => void;
  /** The "Eşyalar" header: focus lands here once the last suggestion is added or removed. */
  headerRef?: RefObject<Text | null>;
  /** The review plan's numbers and highlight. */
  planRows?: PlanRows;
}
/** "Sen ekledin" for marks, "Algılandı" for added detector boxes: placed by us, so the size is editable. */
function sourceBadge(object: CaptureObject, t: TFunction): string {
  return object.source === 'MANUAL' ? t('capture.objects.manual') : object.source === 'DETECTOR' ? t('capture.objects.detected') : '';
}
export function ObjectCorrections({ input, meta, edited, typeConfirmed, disabled, selected, onSelect, headerRef, planRows }: Props) {
  const { t, i18n } = useTranslation();
  return <Card testID="capture-objects" style={{ gap: spacing[3] }}>
    <Text ref={headerRef} testID="capture-objects-header" accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.title')}</Text>
    {input.capturedObjects.map((object, index) => {
      // Suggestions are listed in their own group until the user adds them.
      if (isSuggestedObject(meta, index)) return null;
      const name = objectName(object, edited[index] ? undefined : meta?.objects[index]?.attributes);
      const size = t('capture.objects.size', {
        width: formatLength(object.width, i18n.language), depth: formatLength(object.depth, i18n.language), height: formatLength(object.height, i18n.language),
      });
      const row = t('capture.objects.row', { name, size });
      const badges = [sourceBadge(object, t), edited[index] ? t('capture.objects.edited') : '', !typeConfirmed[index] && meta?.objects[index]?.classification?.confidence === 'low' ? t('capture.objects.check') : '', !object.visible ? t('capture.objects.hidden') : ''].filter(Boolean);
      const n = planRows?.objects[index];
      const label = [object.colorHex ? t(`capture.colors.names.${colorName(object.colorHex)}`) : '', row, ...badges].filter(Boolean).join(' · ');
      return <PlanRow key={index} n={n} rows={planRows}><ObjectRow testID={`capture-object-${index}`} colorHex={object.colorHex} label={numbered(n, label)}
        accessibilityLabel={spokenNumbered(n, label)} disabled={disabled} onPress={() => onSelect(index)} /></PlanRow>;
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
  const manual = isPlacedCaptureObject(original);
  const [draft, setDraft] = useState({ category: currentKey, visible: original.visible, ...(manual ? { width: original.width, depth: original.depth, height: original.height } : {}) });
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <KeyboardAvoidingView testID="capture-object-keyboard" behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim }}>
      <View testID="capture-object-modal"
        style={{ maxHeight: '60%', backgroundColor: colors.white, padding: spacing[4], paddingBottom: spacing[8] }}>
        <ScrollView testID="capture-object-scroll" style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{objectName(original, attrs)}</Text>
          {original.colorHex && <ColorSwatch hex={original.colorHex} label={t('capture.colors.color')} />}
          {manual && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{sourceBadge(original, t)}</Text>}
          {manual && (['width', 'depth', 'height'] as const).map((field) => <LengthField key={field} testID={`capture-object-${field}`} label={t(`capture.objects.${field}`)} value={draft[field]!} onChange={(value) => setDraft((current) => ({ ...current, [field]: value }))} />)}
          {needsConfirm && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.objects.suggested')}</Text>}
          <ObjectRow testID="capture-object-current" label={objectName(original, attrs)} selected={draft.category === currentKey}
            disabled={disabled} onPress={() => setDraft((value) => ({ ...value, category: currentKey }))} />
          <ObjectRow testID="capture-object-visible" label={t('capture.objects.show')} checked={draft.visible} disabled={disabled}
            onPress={() => setDraft((value) => ({ ...value, visible: !value.visible }))} />
          <ObjectTypePicker allowUnknownRestore original={original} attrs={attrs} category={draft.category} disabled={disabled}
            onChange={(category) => setDraft((value) => ({ ...value, category }))} />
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

/**
 * Stable row keys for review objects, which have no ids before the server mints them. Accepting a suggestion keeps
 * its object; removing one keeps every other object, so a key never moves to a different item.
 */
const objectKeys = new WeakMap<object, string>();
let nextObjectKey = 0;
export function objectKey(object: CaptureObject): string {
  let key = objectKeys.get(object);
  if (!key) { key = `o${nextObjectKey++}`; objectKeys.set(object, key); }
  return key;
}
function focus(node: Text | View | null | undefined) {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
  const handle = node ? findNodeHandle(node) : null;
  if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
}

/**
 * Detector boxes start as suggestions (precision is low): each is added or removed here, and only added ones
 * are saved. The state is spelled out in text, never shown by colour alone. After Ekle / Kaldır, focus moves to the
 * next suggestion, else this card's header, else the "Eşyalar" header; the result is announced after the move.
 */
export function SuggestedObjects({ input, meta, disabled, objectsHeaderRef, focusedKey = null, onFocusKey, onShowPlan, planRows }: {
  input: CaptureRoomInput; meta: CaptureMeta | null; disabled: boolean; objectsHeaderRef?: RefObject<Text | null>;
  /** The row whose box the plan highlights (an `objectKey`, so it survives other rows being added or removed). */
  focusedKey?: string | null; onFocusKey?: (key: string | null) => void;
  /** Given only while the plan is scrolled out of view: the focused row then offers a jump up to it. */
  onShowPlan?: () => void;
  /** The review plan's numbers and highlight. */
  planRows?: PlanRows;
}) {
  const { t, i18n } = useTranslation();
  const indices = suggestedObjectIndices(meta, input.capturedObjects.length);
  const keys = indices.map((index) => objectKey(input.capturedObjects[index]!));
  const rows = useRef(new Map<string, View | null>());
  const header = useRef<Text>(null);
  const pending = useRef<{ target: string; message: string } | null>(null);
  const signature = keys.join('|');
  useEffect(() => {
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    focus(next.target === 'header' ? header.current : next.target === 'objects' ? objectsHeaderRef?.current : rows.current.get(next.target));
    announceQueued(next.message);
  }, [signature, objectsHeaderRef]);
  if (!indices.length) return null;
  const total = indices.length;
  const act = (position: number, run: () => boolean, message: string) => {
    if (keys[position] === focusedKey) onFocusKey?.(null);
    pending.current = { target: keys[position + 1] ?? (total > 1 ? 'header' : 'objects'), message };
    if (!run()) pending.current = null;
  };
  return <Card testID="capture-suggestions" style={{ gap: spacing[3] }}>
    <Text ref={header} testID="capture-suggestions-header" accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.suggestions.title', { count: total })}</Text>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.suggestions.help')}</Text>
    {indices.map((index, position) => {
      const object = input.capturedObjects[index]!;
      const key = keys[position]!;
      const name = objectName(object);
      const size = t('capture.objects.size', {
        width: formatLength(object.width, i18n.language), depth: formatLength(object.depth, i18n.language), height: formatLength(object.height, i18n.language),
      });
      // Names often repeat (two chairs): labels and announcements carry the size and the position too.
      const item = t('capture.suggestions.item', { name, size, n: position + 1, total });
      const surface = object.anchor ? t(`capture.suggestions.surface.${object.anchor}`, { defaultValue: '' }) : '';
      const row = [t('capture.objects.row', { name, size }), surface, t('capture.suggestions.state')].filter(Boolean).join(' · ');
      const focused = focusedKey === key;
      const n = planRows?.objects[index];
      return <PlanRow key={key} n={n} rows={planRows}><View testID={`capture-suggestion-${index}`} style={{ gap: spacing[2], borderWidth: focused ? 2 : 1, borderStyle: 'dashed', borderColor: focused ? colors.copper[600] : colors.ink[500], borderRadius: 8, padding: spacing[3] }}>
        {/* The row is a toggle: it shows the box on the plan. The plan itself is aria-hidden, so the toggle's state is
            spoken here; the "Show on plan" button serves sighted, Switch Control and Voice Control users. */}
        <Pressable ref={(node) => { if (node) rows.current.set(key, node); else rows.current.delete(key); }}
          testID={`capture-suggestion-text-${index}`} accessibilityRole="togglebutton" accessibilityLabel={spokenNumbered(n, row)}
          accessibilityHint={t(focused ? 'capture.suggestions.hideHint' : 'capture.suggestions.showHint')} accessibilityState={{ selected: focused }}
          onPress={() => {
            if (focused) { onFocusKey?.(null); announceQueued(t('capture.suggestions.hidden', { item })); return; }
            onFocusKey?.(key);
            announceQueued(t('capture.suggestions.shown', { item }));
          }} style={{ minHeight: 44, justifyContent: 'center', gap: spacing[1] }}>
          <Text accessible={false} maxFontSizeMultiplier={MAX_FONT_SCALE}>{numbered(n, row)}</Text>
          {/* Not colour alone: an icon and a word mark the row whose box is on the plan. */}
          {focused && <View accessible={false} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
            <Eye size={16} color={colors.copper[600]} />
            <Text accessible={false} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.copper[600] }}>{t('capture.suggestions.onPlan')}</Text>
          </View>}
        </Pressable>
        {/* The button unmounts once the plan is in view, so VoiceOver focus returns to the row toggle first. */}
        {focused && onShowPlan && <Button testID={`capture-suggestion-showplan-${index}`} size="sm" variant="ghost"
          onPress={() => { onShowPlan(); focus(rows.current.get(key)); }}>
          {t('capture.suggestions.showPlan')}
        </Button>}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[3] }}>
          <Button testID={`capture-suggestion-add-${index}`} size="sm" variant="secondary" disabled={disabled}
            accessibilityLabel={t('capture.suggestions.addLabel', { item })}
            onPress={() => act(position, () => acceptSuggestions([index]), t('capture.suggestions.added', { item }))}>
            {t('capture.suggestions.add')}
          </Button>
          <Button testID={`capture-suggestion-remove-${index}`} size="sm" variant="secondary" disabled={disabled}
            accessibilityLabel={t('capture.suggestions.removeLabel', { item })}
            onPress={() => act(position, () => removeObject(index), t('capture.suggestions.removed', { item }))}>
            {t('capture.suggestions.remove')}
          </Button>
        </View>
      </View></PlanRow>;
    })}
    <Button testID="capture-suggestions-add-all" variant="secondary" disabled={disabled}
      accessibilityLabel={t('capture.suggestions.addAllLabel', { count: total })}
      onPress={() => {
        onFocusKey?.(null);
        pending.current = { target: 'objects', message: t('capture.suggestions.addedAll', { count: total }) };
        if (!acceptSuggestions(indices)) pending.current = null;
      }}>
      {t('capture.suggestions.addAll')}
    </Button>
  </Card>;
}
