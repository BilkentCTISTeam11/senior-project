import type { DesignListItem } from '@keyif/api-client';
import { Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useDesigns } from '../rooms/rooms.api';
import { colors, spacing } from '../theme';
import { Button, Spinner } from '../ui';

export function DesignAttachment({ onSelect, onClose }: { onSelect: (design: DesignListItem) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const query = useDesigns();
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}><View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }}><View style={{ maxHeight: '80%', backgroundColor: colors.white, padding: spacing.gutter, paddingBottom: spacing[8], gap: spacing[3] }}>
    <Text accessibilityRole="header">{t('messages.attachDesign')}</Text>
    {query.isPending ? <Spinner /> : query.isError ? <><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button></> : <ScrollView keyboardShouldPersistTaps="handled">{query.data?.length ? query.data.map((design) => <Button key={design.id} testID={`attach-design-${design.id}`} variant="ghost" block onPress={() => { onSelect(design); onClose(); }}>{design.name}</Button>) : <Text>{t('rooms.emptyDesigns')}</Text>}</ScrollView>}
    <Button block variant="ghost" onPress={onClose}>{t('common.cancel')}</Button>
  </View></View></Modal>;
}
