import { ApiError } from '@keyif/api-client';
import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { registerVendor } from '../../../account/account.api';
import { validateRegistration } from '../../../account/model';
import { PrivacyConsent } from '../../../account/PrivacyConsent';
import { useSession } from '../../../auth/session';
import { colors, spacing, typography } from '../../../theme';
import { AppBar, Button, Field, Screen } from '../../../ui';

export default function RegisterVendor() {
  const { t } = useTranslation();
  const adoptTokens = useSession((s) => s.adoptTokens);
  const [form, setForm] = useState({ companyName: '', taxId: '', websiteUrl: '', name: '', email: '', password: '', locationName: '', address: '', city: '', district: '' });
  const [privacy, setPrivacy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [emailError, setEmailError] = useState('');
  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
  const valid = validateRegistration(form.name, form.email, form.password, privacy);
  const vendorValid = Object.values(valid).every(Boolean) && form.companyName.trim().length >= 2 && /^\d{10,11}$/.test(form.taxId) &&
    form.locationName.trim().length > 0 && form.address.trim().length >= 5 && form.city.trim().length > 0 &&
    (!form.websiteUrl || /^https?:\/\//.test(form.websiteUrl));
  async function submit() {
    setSubmitted(true);
    if (!vendorValid || busy) return;
    setBusy(true); setError(''); setEmailError('');
    try {
      const pair = await registerVendor({
        name: form.name.trim(), email: form.email.trim(), password: form.password,
        companyName: form.companyName.trim(), taxId: form.taxId,
        ...(form.websiteUrl ? { websiteUrl: form.websiteUrl.trim() } : {}), privacyConsent: true,
        location: { name: form.locationName.trim(), address: form.address.trim(), city: form.city.trim(),
          ...(form.district.trim() ? { district: form.district.trim() } : {}) },
      });
      await adoptTokens(pair);
      router.replace('/auth/vendor-submitted');
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'EMAIL_TAKEN') setEmailError(t('account.emailTaken'));
      else setError(t('common.error'));
    } finally { setBusy(false); }
  }
  const field = (key: keyof typeof form, label: string, options?: { optional?: boolean; hint?: string; secure?: boolean; email?: boolean }) =>
    <Field key={key} label={label} value={form[key]} onChangeText={set(key)} hint={options?.hint} secureTextEntry={options?.secure} autoComplete={options?.secure ? 'new-password' : options?.email ? 'email' : undefined}
      autoCapitalize={options?.email ? 'none' : undefined} keyboardType={options?.email ? 'email-address' : undefined}
      error={key === 'email' && emailError ? emailError : submitted && !options?.optional && !form[key].trim() ? t('account.required') : undefined} />;
  const section = (title: string) => <Text style={{ color: colors.emerald[600], fontSize: typography.sizes[15], fontWeight: typography.weights.semibold }}>{title}</Text>;
  return <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <Screen scroll padded={false}><AppBar title={t('register.vendor.heading')} back safeArea={false} />
      <View style={{ paddingHorizontal: spacing.gutter, paddingBottom: spacing[10], gap: spacing[4] }}>
        <Text style={{ color: colors.ink[700] }}>{t('register.vendor.subtitle')}</Text>
        {section(t('register.vendor.company'))}
        {field('companyName', t('fields.companyName'))}
        {field('taxId', t('fields.taxId'), { hint: t('fields.taxIdHint') })}
        {field('websiteUrl', t('fields.website'), { optional: true })}
        {section(t('register.vendor.contact'))}
        {field('name', t('fields.contactName'))}
        {field('email', t('fields.email'), { email: true })}
        {field('password', t('fields.password'), { secure: true, hint: t('fields.passwordHint') })}
        {section(t('register.vendor.location'))}
        {field('locationName', t('fields.locationName'))}
        {field('address', t('fields.address'))}
        {field('city', t('fields.city'))}
        {field('district', t('fields.district'), { optional: true })}
        <PrivacyConsent checked={privacy} onChange={setPrivacy} seller />
        {submitted && !privacy && <Text style={{ color: colors.danger }}>{t('account.consentRequired')}</Text>}
        {submitted && !vendorValid && <Text style={{ color: colors.danger }}>{t('account.checkFields')}</Text>}
        {!!error && <Text style={{ color: colors.danger }}>{error}</Text>}
        <Button block loading={busy} onPress={() => { void submit(); }}>{t('register.vendor.submit')}</Button>
        <Text style={{ color: colors.ink[500] }}>{t('register.vendor.intro')}</Text>
      </View>
    </Screen>
  </KeyboardAvoidingView>;
}
