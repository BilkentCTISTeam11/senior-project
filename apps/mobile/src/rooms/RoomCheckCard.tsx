import { ApiError, type Room } from '@keyif/api-client';
import { CAPTURE_CHECK_THRESHOLDS } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { ObjectRow, ObjectTypePicker } from '../capture/ObjectTypePicker';
import { captureCategoryName } from '../capture/captureCategoryName';
import { colors, spacing } from '../theme';
import { Card, Spinner, toast } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { announce } from '../ui/announceError';
import { captureCheckHighlight, captureCheckText, editorTab, rescanOnly, type CaptureCheck } from './captureCheckText';
import { openRoom } from './openRoom';
import { changeCapturedObjectType, confirmCaptureCheck, roomsKey } from './rooms.api';

function Action({ label, sentence, disabled, onPress }: { label: string; sentence?: string; disabled: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={sentence ? `${label}: ${sentence}` : label}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', padding: spacing[3], borderWidth: 1, borderRadius: 8, borderColor: colors.ink[500], opacity: disabled ? 0.6 : 1 }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{label}</Text>
  </Pressable>;
}

export function RoomCheckCard({ room, document, timedOut, retry, selectedKey, onSelect, objectNames }: {
  room: Room; document: RoomDocument; timedOut: boolean; retry: () => void;
  selectedKey?: string; onSelect: (item: CaptureCheck) => void; objectNames?: string[];
}) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState('');
  const [picker, setPicker] = useState<{ objectId: string; category: string } | null>(null);
  const status = room.captureStatus;
  const statusText = !status ? '' : t(status === 'PENDING' ? timedOut ? 'roomCheck.timeout' : 'roomCheck.pending'
    : status === 'VALIDATED' ? 'roomCheck.validated' : status === 'REJECTED' ? 'roomCheck.rejected' : 'roomCheck.questions');
  const previousStatusText = useRef(statusText);
  useEffect(() => {
    if (previousStatusText.current !== statusText) {
      previousStatusText.current = statusText;
      if (statusText) announce(statusText);
    }
  }, [statusText]);
  const report = room.captureReport;
  const items = report?.items.filter((item) => item.code !== 'CHECK_ERROR') ?? [];
  const questions = items.filter((item) => item.severity === 'ASK' && !item.confirmedAt);
  const notes = items.filter((item) => item.severity === 'INFO');
  const confirmed = items.filter((item) => item.severity === 'ASK' && item.confirmedAt).length;
  const selectedObject = document.capturedObjects.find((object) => object.id === picker?.objectId);
  const disabled = busy || status === 'PENDING';
  function showNotice(message: string) { setNotice(message); announce(message); }
  async function run(action: () => Promise<void>, changingType = false) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNotice('');
    try { await action(); }
    catch (error) {
      if (error instanceof ApiError && (error.statusCode === 404 || error.statusCode === 409 && error.code === (changingType ? 'ROOM_CHANGED' : 'CAPTURE_REPORT_CHANGED'))) {
        setPicker(null);
        if (error.statusCode === 409) showNotice(t(changingType ? 'roomCheck.roomChanged' : 'roomCheck.reportChanged'));
        await queryClient.invalidateQueries({ queryKey: roomsKey });
      } else if (changingType && error instanceof ApiError && error.statusCode === 400 && ['RETYPE_ANCHOR', 'RETYPE_KEY_INVALID'].includes(error.code)) {
        showNotice(t(error.code === 'RETYPE_ANCHOR' ? 'roomCheck.retypeAnchor' : 'roomCheck.retypeKeyInvalid'));
      } else toast.show(t('common.error'));
    } finally { busyRef.current = false; setBusy(false); }
  }
  if (!status) return null;
  return <Card testID="room-check-card" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('roomCheck.title')}</Text>
    <View accessibilityLiveRegion="polite">
      {status === 'PENDING' ? <>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{statusText}</Text>
        {timedOut ? <Action label={t('common.retry')} disabled={busy} onPress={retry} /> : <Spinner />}
      </> : <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{statusText}</Text>}
    </View>
    {!!notice && !picker && <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{notice}</Text>}
    {status === 'NEEDS_USER' && <>
      {questions.map((item) => {
        const sentence = captureCheckText(item, document, t, i18n.language, objectNames);
        const selected = selectedKey === item.key;
        const tab = editorTab(item.code);
        return <View key={item.key} style={{ gap: spacing[2] }}>
          <Pressable testID={`room-check-${item.key}`} accessibilityRole="button" accessibilityLabel={sentence}
            accessibilityState={{ selected }} onPress={() => onSelect(item)} onFocus={() => onSelect(item)}
            style={{ minHeight: 44, padding: spacing[3], borderWidth: selected ? 2 : 1, borderColor: selected ? colors.copper[600] : colors.ink[200] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{sentence}</Text>
            {selected && !!captureCheckHighlight(item) && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('roomCheck.selected')}</Text>}
          </Pressable>
          <Action label={t('roomCheck.confirm')} sentence={sentence} disabled={disabled || !report} onPress={() => {
            void run(() => confirmCaptureCheck(room.id, item.key, report!.checkedAt));
          }} />
          {tab && <>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`roomCheck.editorHint.${tab}`)}</Text>
            <Action label={t('roomCheck.fix')} sentence={sentence} disabled={disabled} onPress={() => { void run(() => openRoom(room, false, { panel: tab, focus: item.target.kind === 'opening' || item.target.kind === 'structure' ? item.target.id : undefined })); }} />
          </>}
          {rescanOnly(item.code) && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('roomCheck.rescan')}</Text>}
          {item.code === 'OBJECT_ANCHOR' && document.capturedObjects.some((object) => object.id === item.target.id) &&
            <Action label={t('roomCheck.changeType')} sentence={sentence} disabled={disabled} onPress={() => {
              setNotice('');
              const object = document.capturedObjects.find((object) => object.id === item.target.id)!;
              setPicker({ objectId: object.id, category: object.category });
            }} />}
        </View>;
      })}
      {confirmed > 0 && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t((report?.items.length ?? 0) >= CAPTURE_CHECK_THRESHOLDS.maxItems ? 'roomCheck.confirmedCapped' : 'roomCheck.confirmed', { count: confirmed })}</Text>}
      {!!notes.length && <View style={{ gap: spacing[2] }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('roomCheck.notes')}</Text>
        {notes.map((item) => <Text key={item.key} maxFontSizeMultiplier={MAX_FONT_SCALE}>{captureCheckText(item, document, t, i18n.language, objectNames)}</Text>)}
      </View>}
    </>}
    {!!picker && !!selectedObject && <Modal visible transparent animationType="slide" onRequestClose={() => { if (!busy) setPicker(null); }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim }}>
        <View accessibilityViewIsModal style={{ maxHeight: '60%', padding: spacing[4], paddingBottom: spacing[8], backgroundColor: colors.white }}>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }} contentContainerStyle={{ gap: spacing[3] }}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('roomCheck.changeType')}</Text>
            <ObjectRow label={captureCategoryName(selectedObject.category, undefined, i18n.language.startsWith('tr') ? 'tr' : 'en', selectedObject.rawCategory) ?? selectedObject.category}
              selected={picker.category === selectedObject.category} disabled={disabled} onPress={() => setPicker({ ...picker, category: selectedObject.category })} />
            <ObjectTypePicker original={selectedObject} category={picker.category} disabled={disabled} onChange={(category) => setPicker({ ...picker, category })} />
          </ScrollView>
          <View style={{ gap: spacing[2], paddingTop: spacing[3] }}>
            {!!notice && <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{notice}</Text>}
            <Action label={t('capture.native.done')} disabled={disabled || picker.category === selectedObject.category} onPress={() => {
              void run(async () => { await changeCapturedObjectType(room.id, selectedObject.id, picker.category); setPicker(null); }, true);
            }} />
            <Action label={t('common.cancel')} disabled={busy} onPress={() => setPicker(null)} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>}
  </Card>;
}
