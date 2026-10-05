import { Pressable, Text, TextInput, View } from 'react-native';
import { Paperclip } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { Button } from '../ui';

export function Composer({ body, onChange, onSend, sending = false, disabled = false, disabledHint, onAttach }: {
  body: string; onChange: (body: string) => void; onSend: () => void; sending?: boolean; disabled?: boolean; disabledHint?: string; onAttach?: () => void;
}) {
  const { t } = useTranslation();
  return <View style={{ gap: spacing[2] }}>
    <View style={{ flexDirection: 'row', alignItems: 'stretch', gap: spacing[2] }}>
      {onAttach && <Pressable testID="attach-design" accessibilityRole="button" accessibilityLabel={t('messages.attachDesign')} accessibilityState={{ disabled: sending }} accessibilityHint={sending ? t('messages.attachBusyHint') : undefined} disabled={sending} onPress={onAttach}
        style={({ pressed }) => ({ minWidth: 56, minHeight: 88, paddingHorizontal: spacing[1], borderRadius: radii.md, borderWidth: 1, borderColor: sending ? colors.ink[500] : colors.ink[200], backgroundColor: sending || pressed ? colors.ink[100] : colors.white, alignItems: 'center', justifyContent: 'center', gap: spacing[1] })}>
        <Paperclip size={22} color={sending ? colors.ink[700] : colors.emerald[600]} />
        <Text style={{ color: sending ? colors.ink[700] : colors.emerald[600], fontSize: typography.sizes[12] }}>{t('messages.attachShort')}</Text>
      </Pressable>}
    <TextInput testID="message-body" accessibilityLabel={t('messages.message')} placeholder={t('messages.placeholder')}
      multiline maxLength={4000} value={body} onChangeText={onChange}
      style={{ flex: 1, minHeight: 88, maxHeight: 160, padding: spacing[3], borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.md, backgroundColor: colors.white, color: colors.ink[950], textAlignVertical: 'top' }} />
    </View>
    {body.length >= 3600 && <Text accessibilityLiveRegion="polite" style={{ color: colors.ink[500] }}>{t('messages.counter', { count: body.length, limit: 4000 })}</Text>}
    <Button testID="message-send" accessibilityHint={sending ? t('messages.sendBusyHint') : disabled ? disabledHint : !body.trim() ? t('messages.sendEmptyHint') : body.length > 4000 ? t('messages.sendLimitHint') : undefined} block disabled={disabled || !body.trim() || body.length > 4000} loading={sending} onPress={onSend}>{t('messages.send')}</Button>
  </View>;
}
