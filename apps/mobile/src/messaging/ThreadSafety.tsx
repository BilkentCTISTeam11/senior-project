import { ApiError } from '@keyif/api-client';
import { Flag } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, ScrollView, Text, View } from 'react-native';
import { colors, spacing } from '../theme';
import { Button, Chip, ChipRow, Field, IconButton, toast } from '../ui';
import { REPORT_REASONS, useReportThread, useSetBlocked, type ReportReason } from './messaging.api';

/**
 * TF-11 (App Review 1.2): "Raporla" for both sides and, for the customer, "Engelle" / "Engeli kaldır". A report goes to the
 * Renoda team (admin "Mesaj raporları"); a block stops both sides from writing until the customer unblocks.
 */
export function ThreadSafetyButton({ threadId, customer, blocked }: { threadId: string; customer: boolean; blocked: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <>
    <IconButton testID="thread-safety" accessibilityLabel={t('messages.safety.open')} icon={<Flag color={colors.ink[700]} size={20} />} onPress={() => setOpen(true)} />
    {open && <ThreadSafetySheet threadId={threadId} customer={customer} blocked={blocked} onClose={() => setOpen(false)} />}
  </>;
}

function ThreadSafetySheet({ threadId, customer, blocked, onClose }: { threadId: string; customer: boolean; blocked: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const report = useReportThread(threadId);
  const block = useSetBlocked(threadId);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const alreadyOpen = report.error instanceof ApiError && report.error.code === 'REPORT_OPEN';
  const send = () => {
    if (!reason || report.isPending) return;
    report.mutate({ reason, note: note.trim() || undefined }, {
      onSuccess: (result) => { toast.show(t('messages.report.sent', { number: result.number })); onClose(); },
    });
  };
  const toggleBlock = () => {
    if (block.isPending) return;
    block.mutate(!blocked, {
      onSuccess: (result) => { toast.show(t(result.blocked ? 'messages.block.done' : 'messages.block.undone')); onClose(); },
      onError: () => toast.show(t('common.error')),
    });
  };
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}><View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }}>
    <View testID="thread-safety-sheet" style={{ maxHeight: '90%', backgroundColor: colors.white, padding: spacing.gutter, paddingBottom: spacing[8], gap: spacing[3] }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing[3] }}>
        <Text accessibilityRole="header" style={{ color: colors.ink[950], fontWeight: '600' }}>{t('messages.report.title')}</Text>
        <Text style={{ color: colors.ink[700] }}>{t('messages.report.intro')}</Text>
        <Text style={{ color: colors.ink[700] }}>{t('messages.report.reason')}</Text>
        <ChipRow>{REPORT_REASONS.map((value) => <Chip key={value} testID={`report-reason-${value}`} active={reason === value} onPress={() => setReason(value)}>{t(`messages.report.reasons.${value}`)}</Chip>)}</ChipRow>
        <Field testID="report-note" label={t('messages.report.note')} value={note} onChangeText={setNote} multiline maxLength={1000} />
        {alreadyOpen ? <Text accessibilityRole="alert">{t('messages.report.alreadyOpen')}</Text>
          : report.isError ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{t('common.error')}</Text> : null}
        <Button testID="report-send" block disabled={!reason || alreadyOpen} loading={report.isPending} onPress={send}>{t('messages.report.send')}</Button>
        {customer && <View style={{ gap: spacing[2], paddingTop: spacing[3], borderTopWidth: 1, borderColor: colors.ink[200] }}>
          <Text accessibilityRole="header" style={{ color: colors.ink[950], fontWeight: '600' }}>{t(blocked ? 'messages.block.unblockTitle' : 'messages.block.title')}</Text>
          <Text style={{ color: colors.ink[700] }}>{t(blocked ? 'messages.block.unblockBody' : 'messages.block.body')}</Text>
          <Button testID="block-toggle" block variant={blocked ? 'secondary' : 'danger'} loading={block.isPending} onPress={toggleBlock}>{t(blocked ? 'messages.block.unblock' : 'messages.block.block')}</Button>
        </View>}
      </ScrollView>
      <Button block variant="ghost" onPress={onClose}>{t('common.cancel')}</Button>
    </View>
  </View></Modal>;
}
