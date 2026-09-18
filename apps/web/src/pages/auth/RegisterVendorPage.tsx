import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { useRegisterVendor } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { SectionLabel } from '../../components/ui/Card';
import { Field, TextArea } from '../../components/ui/Field';
import { PageHeader } from '../../components/ui/PageHeader';

/** Screen 26b — Create account · Vendor [FR-ACC-02]: company, tax id, contact, at least one store location. */
export function RegisterVendorPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const register = useRegisterVendor();
  const [f, setF] = useState({
    name: '',
    email: '',
    password: '',
    companyName: '',
    taxId: '',
    contactPhone: '',
    websiteUrl: '',
    description: '',
    locName: '',
    address: '',
    city: '',
    district: '',
    privacy: false,
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
    setF((s) => ({ ...s, [k]: e.target.type === 'checkbox' ? Boolean(e.target.checked) : e.target.value }));

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await register
      .mutateAsync({
        name: f.name,
        email: f.email,
        password: f.password,
        companyName: f.companyName,
        taxId: f.taxId,
        contactPhone: f.contactPhone || undefined,
        websiteUrl: f.websiteUrl || undefined,
        description: f.description || undefined,
        privacyConsent: true,
        location: { name: f.locName, address: f.address, city: f.city, district: f.district || undefined },
      })
      .catch(() => null);
    if (ok) navigate('/register/vendor/submitted', { replace: true });
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <PageHeader title={t('register.vendor.title')} back="/register" />
      <p className="text-sm text-ink-500">{t('register.vendor.intro')}</p>
      {register.isError && (
        <Alert tone="danger">
          {isApiError(register.error) ? register.error.message : t('common.error')}
          {isApiError(register.error) && Array.isArray(register.error.details) && (
            <ul className="mt-1 list-disc pl-5">
              {(register.error.details as string[]).map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      <SectionLabel>{t('register.vendor.company')}</SectionLabel>
      <Field label={t('fields.companyName')} required minLength={2} value={f.companyName} onChange={set('companyName')} />
      <Field
        label={t('fields.taxId')}
        required
        inputMode="numeric"
        pattern="\d{10,11}"
        hint={t('fields.taxIdHint')}
        value={f.taxId}
        onChange={set('taxId')}
      />
      <Field label={t('fields.website')} type="url" placeholder="https://" value={f.websiteUrl} onChange={set('websiteUrl')} />
      <TextArea label={t('fields.description')} maxLength={2000} value={f.description} onChange={set('description')} />

      <SectionLabel>{t('register.vendor.contact')}</SectionLabel>
      <Field label={t('fields.contactName')} required minLength={2} value={f.name} onChange={set('name')} />
      <Field label={t('fields.email')} type="email" required value={f.email} onChange={set('email')} />
      <Field label={t('fields.phone')} type="tel" value={f.contactPhone} onChange={set('contactPhone')} />
      <Field label={t('fields.password')} type="password" required minLength={8} hint={t('fields.passwordHint')} value={f.password} onChange={set('password')} />

      <SectionLabel>{t('register.vendor.location')}</SectionLabel>
      <Field label={t('fields.locationName')} required value={f.locName} onChange={set('locName')} />
      <Field label={t('fields.address')} required minLength={5} value={f.address} onChange={set('address')} />
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('fields.city')} required value={f.city} onChange={set('city')} />
        <Field label={t('fields.district')} value={f.district} onChange={set('district')} />
      </div>

      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" required className="mt-1 size-4" checked={f.privacy} onChange={set('privacy')} />
        <span>
          {t('register.privacyPrefix')}{' '}
          <Link to="/privacy" className="underline">
            {t('register.privacyLink')}
          </Link>
        </span>
      </label>
      <Button type="submit" block loading={register.isPending}>
        {t('register.vendor.submit')}
      </Button>
    </form>
  );
}
