import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { useRegisterVendor } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { Field, TextArea } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';
import { currentSurface } from '../../surface/surface';

function Section({ title }: { title: string }) {
  return <h2 className="pt-1 text-sm font-semibold text-emerald-600">{title}</h2>;
}

/**
 * Screen 32 — Register · Vendor [FR-ACC-02]: company, tax id, contact, at least one store location.
 * On the partner host (P5) it is the vendor application, with copy that promises no plan, price or trial (D3) and asks
 * for a separate business address (D4).
 */
export function RegisterVendorPage() {
  const { t } = useTranslation();
  const partner = currentSurface() === 'partner';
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
  const set =
    (k: keyof typeof f) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
      setF((s) => ({
        ...s,
        [k]: e.target.type === 'checkbox' ? Boolean(e.target.checked) : e.target.value,
      }));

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
        location: {
          name: f.locName,
          address: f.address,
          city: f.city,
          district: f.district || undefined,
        },
      })
      .catch(() => null);
    if (ok) navigate('/register/vendor/submitted', { replace: true });
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{partner ? t('partner.apply.heading') : t('register.vendor.heading')}</h1>
        <p className="mt-1 text-sm text-ink-500">{partner ? t('partner.apply.subtitle') : t('register.vendor.subtitle')}</p>
      </div>
      {register.isError && (
        <Alert tone="danger">
          {toErrorText(t, register.error, partner ? 'partner.apply' : undefined)}
          {isApiError(register.error) && Array.isArray(register.error.details) && (
            <ul className="mt-1 list-disc pl-5">
              {(register.error.details as string[]).map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      <Section title={t('register.vendor.company')} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t('fields.companyName')}
          required
          minLength={2}
          value={f.companyName}
          onChange={set('companyName')}
        />
        <Field
          label={t('fields.taxId')}
          required
          inputMode="numeric"
          pattern="\d{10,11}"
          hint={t('fields.taxIdHint')}
          value={f.taxId}
          onChange={set('taxId')}
        />
      </div>
      <Field
        label={t('fields.website')}
        type="url"
        placeholder="https://"
        value={f.websiteUrl}
        onChange={set('websiteUrl')}
      />

      <Section title={t('register.vendor.contact')} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t('fields.contactName')}
          required
          minLength={2}
          value={f.name}
          onChange={set('name')}
        />
        <Field
          label={t('fields.email')}
          type="email"
          required
          hint={partner ? t('partner.apply.emailHint') : undefined}
          value={f.email}
          onChange={set('email')}
        />
      </div>
      <Field
        label={t('fields.password')}
        type="password"
        required
        minLength={8}
        hint={t('fields.passwordHint')}
        value={f.password}
        onChange={set('password')}
      />

      <Section title={t('register.vendor.location')} />
      <Field
        label={t('fields.locationName')}
        required
        value={f.locName}
        onChange={set('locName')}
      />
      <Field
        label={t('fields.address')}
        required
        minLength={5}
        value={f.address}
        onChange={set('address')}
      />
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('fields.city')} required value={f.city} onChange={set('city')} />
        <Field label={t('fields.district')} value={f.district} onChange={set('district')} />
      </div>

      {/* Optional profile details are not on the Figma card; kept behind a disclosure so nothing is lost. */}
      <details className="rounded-xl border border-ink-200 px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold text-ink-700">
          {t('register.vendor.optional')}
        </summary>
        <div className="mt-3 space-y-3">
          <Field
            label={t('fields.phone')}
            type="tel"
            value={f.contactPhone}
            onChange={set('contactPhone')}
          />
          <TextArea
            label={t('fields.description')}
            maxLength={2000}
            value={f.description}
            onChange={set('description')}
          />
        </div>
      </details>

      <Checkbox required checked={f.privacy} onChange={set('privacy')}>
        {t('register.privacyPrefix')}{' '}
        <Link to="/privacy" className="underline">
          {t('register.privacyLink')}
        </Link>
      </Checkbox>
      <Button type="submit" block loading={register.isPending}>
        {t('register.vendor.submit')}
      </Button>
      <p className="text-xs text-ink-500">{partner ? t('partner.apply.intro') : t('register.vendor.intro')}</p>
    </form>
  );
}
