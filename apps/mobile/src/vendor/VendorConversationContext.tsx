import { Image } from 'expo-image';
import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing } from '../theme';
import { Button, Spinner } from '../ui';
import { requestNumber, useInquiryAction, useInquiryContext } from './inbox.api';

export function VendorConversationContext({ id, approved, status }: { id: string; approved: boolean; status: 'OPEN' | 'CLOSED' }) {
  const { t, i18n } = useTranslation();
  const context = useInquiryContext(id);
  const action = useInquiryAction(id);
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const data = context.data;
  const stock = (value: number | null) => value === null ? t('vendorInbox.unknownStock') : t('vendorInbox.stock', { count: value });
  const lead = (value: number | null) => value === null ? t('vendorInbox.unknownLead') : t('vendorInbox.lead', { count: value });
  const money = (value: number, currency: string) => new Intl.NumberFormat(i18n.language, { style: 'currency', currency }).format(value);
  return <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[2] }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <Button testID="thread-context-toggle" variant="ghost" aria-expanded={expanded} accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}>{t('vendorInbox.context')}</Button>
      {approved && <Button testID="thread-actions" variant="ghost" aria-expanded={menu} accessibilityState={{ expanded: menu }} onPress={() => setMenu(!menu)}>{t('vendorInbox.actions')}</Button>}
    </View>
    {action.isError && <Text accessibilityRole="alert">{t('vendorInbox.actionError')}</Text>}
    {approved && menu && data && <View style={{ gap: spacing[1] }}>
      <Button testID="thread-close-reopen" disabled={action.isPending} onPress={() => action.mutate({ kind: status === 'CLOSED' ? 'reopen' : 'close' })}>{t(status === 'CLOSED' ? 'vendorInbox.reopen' : 'vendorInbox.close')}</Button>
      <Button testID="thread-route" variant="secondary" accessibilityRole="switch" aria-checked={!!data.thread.routedAt} accessibilityState={{ checked: !!data.thread.routedAt, disabled: action.isPending }} disabled={action.isPending} onPress={() => action.mutate({ kind: 'route', routed: !data.thread.routedAt })}>{t('vendorInbox.routed')}</Button>
      <Text>{t('vendorInbox.routeHelp')}</Text>
      <Button testID="thread-note-edit" variant="secondary" disabled={action.isPending} onPress={() => { setNote(data.thread.vendorNote ?? ''); setEditing(true); }}>{t('vendorInbox.editNote')}</Button>
    </View>}
    {expanded && <ScrollView testID="thread-context" style={{ maxHeight: 240 }} contentContainerStyle={{ gap: spacing[2], paddingBottom: spacing[2] }}>
      {context.isPending ? <Spinner /> : context.isError ? <><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void context.refetch(); }}>{t('common.retry')}</Button></> : data && <>
        <Text accessibilityRole="header">{requestNumber(data.thread.number)} · {t(`vendorInbox.source.${data.thread.source}`)} · {t(`vendorInbox.status.${data.thread.status}`)}</Text>
        <Text>{data.customer.name}</Text>
        {data.product && <View style={{ gap: spacing[1] }}>
          {data.product.thumbnailUrl && <Image accessibilityLabel={data.product.name} source={{ uri: data.product.thumbnailUrl }} style={{ width: 64, height: 64, borderRadius: radii.md }} />}
          <Text>{data.product.name}</Text><Text>{stock(data.product.stock)} · {lead(data.product.leadTimeDays)}</Text>
          {data.product.variants.map((variant, index) => <Text key={index}>{variant.name} · {stock(variant.stock)} · {lead(variant.leadTimeDays)} · {t(variant.available ? 'vendorInbox.available' : 'vendorInbox.unavailable')}</Text>)}
        </View>}
        {data.design && <View><Text>{data.design.name} · {data.design.roomName}</Text><Text>{t('vendorInbox.designSummary', { count: data.design.itemCount, total: money(data.design.total, data.design.currency) })}</Text>{data.design.lines.map((line, index) => <Text key={index}>{line.name}{line.variantName ? ` · ${line.variantName}` : ''}</Text>)}</View>}
        <Text accessibilityRole="header">{t('vendorInbox.note')}</Text><Text testID="thread-private-note">{data.thread.vendorNote || t('vendorInbox.noNote')}</Text>
      </>}
    </ScrollView>}
    {editing && approved && <Modal transparent animationType="slide" onRequestClose={() => setEditing(false)}><KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }}><View accessibilityViewIsModal style={{ backgroundColor: colors.white, padding: spacing.gutter, paddingBottom: spacing[8], gap: spacing[3] }}>
      <Text accessibilityRole="header">{t('vendorInbox.note')}</Text>
      <TextInput testID="thread-note-input" maxFontSizeMultiplier={1.6} accessibilityLabel={t('vendorInbox.note')} multiline maxLength={2000} value={note} onChangeText={setNote} style={{ minHeight: 100, maxHeight: 180, borderWidth: 1, borderColor: colors.ink[200], padding: spacing[3], textAlignVertical: 'top' }} />
      <Text>{t('messages.counter', { count: note.length, limit: 2000 })}</Text>
      {action.isError && <Text accessibilityRole="alert">{t('vendorInbox.actionError')}</Text>}
      <Button testID="thread-note-save" loading={action.isPending} onPress={() => action.mutate({ kind: 'note', note }, { onSuccess: () => setEditing(false) })}>{t('vendorInbox.saveNote')}</Button>
      <Button variant="ghost" onPress={() => setEditing(false)}>{t('common.cancel')}</Button>
    </View></KeyboardAvoidingView></Modal>}
  </View>;
}

export function ReopenInquiry({ id }: { id: string }) {
  const { t } = useTranslation();
  const action = useInquiryAction(id);
  return <><Button testID="thread-reopen" loading={action.isPending} onPress={() => action.mutate({ kind: 'reopen' })}>{t('vendorInbox.reopen')}</Button>{action.isError && <Text accessibilityRole="alert">{t('vendorInbox.actionError')}</Text>}</>;
}
