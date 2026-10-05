import { Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing } from '../theme';
import { Button } from '../ui';

export function Composer({ body, onChange, onSend, sending = false, disabled = false, disabledHint }: {
  body: string; onChange: (body: string) => void; onSend: () => void; sending?: boolean; disabled?: boolean; disabledHint?: string;
}) {
  const { t } = useTranslation();
  return <View style={{ gap: spacing[2] }}>
    <TextInput testID="message-body" accessibilityLabel={t('messages.message')} placeholder={t('messages.placeholder')}
      multiline maxLength={4000} value={body} onChangeText={onChange}
      style={{ minHeight: 88, maxHeight: 160, padding: spacing[3], borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.md, backgroundColor: colors.white, color: colors.ink[950], textAlignVertical: 'top' }} />
    {body.length >= 3600 && <Text accessibilityLiveRegion="polite" style={{ color: colors.ink[500] }}>{t('messages.counter', { count: body.length, limit: 4000 })}</Text>}
    <Button testID="message-send" accessibilityHint={sending ? t('messages.sendBusyHint') : disabled ? disabledHint : !body.trim() ? t('messages.sendEmptyHint') : body.length > 4000 ? t('messages.sendLimitHint') : undefined} block disabled={disabled || !body.trim() || body.length > 4000} loading={sending} onPress={onSend}>{t('messages.send')}</Button>
  </View>;
}
