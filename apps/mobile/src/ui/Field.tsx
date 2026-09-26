import { useState, type Ref } from 'react';
import { Eye, EyeOff } from 'lucide-react-native';
import { Text, TextInput, View, type TextInputProps } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { IconButton } from './IconButton';

interface FieldProps extends TextInputProps { label: string; hint?: string; error?: string; inputRef?: Ref<TextInput> }

export function Field({ label, hint, error, secureTextEntry, onFocus, onBlur, inputRef, ...props }: FieldProps) {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(false);
  const [focused, setFocused] = useState(false);
  return <View style={{ gap: spacing[1] }}>
    <Text style={{ color: colors.ink[700], fontSize: typography.sizes[14], fontWeight: typography.weights.medium }}>{label}</Text>
    <View style={{ height: 48, flexDirection: 'row', alignItems: 'center', borderWidth: focused ? 2 : 1, borderColor: error ? colors.danger : focused ? colors.emerald[500] : colors.ink[200], borderRadius: radii.md, backgroundColor: colors.white }}>
      <TextInput ref={inputRef} accessibilityLabel={label} secureTextEntry={secureTextEntry && !revealed} placeholderTextColor={colors.ink[300]} style={{ minHeight: 44, flex: 1, paddingHorizontal: spacing[4], color: colors.ink[950], fontSize: typography.sizes[15] }} onFocus={(event) => { setFocused(true); onFocus?.(event); }} onBlur={(event) => { setFocused(false); onBlur?.(event); }} {...(secureTextEntry ? { autoCapitalize: 'none' as const, autoCorrect: false, spellCheck: false } : {})} {...props} />
      {secureTextEntry && <IconButton accessibilityLabel={t(revealed ? 'mobile.hidePassword' : 'mobile.showPassword')} icon={revealed ? <EyeOff size={20} color={colors.ink[700]} /> : <Eye size={20} color={colors.ink[700]} />} onPress={() => setRevealed((value) => !value)} />}
    </View>
    {!!(error || hint) && <Text style={{ color: error ? colors.danger : colors.ink[500], fontSize: typography.sizes[14] }}>{error || hint}</Text>}
  </View>;
}
