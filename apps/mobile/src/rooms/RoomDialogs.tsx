import { useEffect, useRef, useState } from 'react';
import { ActionSheetIOS, Modal, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { Button } from '../ui';

export type Action = { label: string; destructive?: boolean; onPress: () => void };
/**
 * `onClose` runs on every way out; `onDismiss` (optional) only when the user leaves WITHOUT choosing an action (cancel, backdrop, back),
 * after `onClose`. Choosing an action runs `onClose` then the action, never `onDismiss`.
 */
export function ActionSheet({ title, actions, onClose, onDismiss }: { title: string; actions: Action[]; onClose: () => void; onDismiss?: () => void }) {
  const { t } = useTranslation();
  const initial = useRef({ title, actions, onClose, onDismiss, cancel: t('common.cancel') });
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const { title, actions, onClose, onDismiss, cancel } = initial.current;
    ActionSheetIOS.showActionSheetWithOptions({ title, options: [...actions.map((a) => a.label), cancel], cancelButtonIndex: actions.length, destructiveButtonIndex: actions.findIndex((a) => a.destructive) }, (index) => {
      onClose();
      if (index < actions.length) actions[index]?.onPress();
      else onDismiss?.();
    });
  }, []);
  if (Platform.OS === 'ios') return null;
  const dismiss = () => { onClose(); onDismiss?.(); };
  return <Modal transparent visible animationType="slide" onRequestClose={dismiss}><Pressable style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }} onPress={dismiss}>
    <View style={{ backgroundColor: colors.white, borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card, padding: spacing[4], gap: spacing[2] }} onStartShouldSetResponder={() => true}>
      <Text style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{title}</Text>
      {actions.map((a) => <Button key={a.label} variant={a.destructive ? 'danger' : 'secondary'} block onPress={() => { onClose(); a.onPress(); }}>{a.label}</Button>)}
      <Button variant="ghost" block onPress={dismiss}>{t('common.cancel')}</Button>
    </View>
  </Pressable></Modal>;
}
export function NameDialog({ title, initial, onSave, onClose }: { title: string; initial: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  return <Modal transparent visible animationType="fade" onRequestClose={onClose}><View style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: spacing[5] }}>
    <View style={{ backgroundColor: colors.white, borderRadius: radii.card, padding: spacing[5], gap: spacing[4] }}>
      <Text style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{title}</Text>
      <TextInput accessibilityLabel={t('rooms.name')} value={name} onChangeText={setName} maxLength={80} autoFocus style={{ minHeight: 48, borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.md, paddingHorizontal: spacing[3] }} />
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] }}><Button variant="ghost" onPress={onClose}>{t('common.cancel')}</Button><Button loading={busy} disabled={!name.trim()} onPress={() => { setBusy(true); void onSave(name.trim()).finally(() => setBusy(false)); }}>{t('common.save')}</Button></View>
    </View>
  </View></Modal>;
}
export function ConfirmDialog({ title, onConfirm, onClose }: { title: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  return <Modal transparent visible animationType="fade" onRequestClose={onClose}><View style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: spacing[5] }}>
    <View style={{ backgroundColor: colors.white, borderRadius: radii.card, padding: spacing[5], gap: spacing[4] }}>
      <Text style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{title}</Text>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] }}><Button variant="ghost" onPress={onClose}>{t('common.cancel')}</Button><Button variant="danger" loading={busy} onPress={() => { setBusy(true); void onConfirm().finally(() => setBusy(false)); }}>{t('rooms.delete')}</Button></View>
    </View>
  </View></Modal>;
}
