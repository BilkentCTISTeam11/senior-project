import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate } from 'react-router';
import { api, isApiError } from '../../api/client';
import { usePrincipal } from '../../auth/auth.store';
import { Button } from '../../components/ui/Button';
import { useVendorAccess } from '../../vendor/access';
import { enrollmentEndpoint, type EnrollmentStatus, type EnrollmentType, useSandboxEnrollment } from '../../vendor/sandbox-enrollment';

import { VendorBankChange } from './VendorBankChange';

const typeOptions: EnrollmentType[] = ['PERSONAL', 'PRIVATE_COMPANY', 'LIMITED_OR_JOINT_STOCK_COMPANY'];
const control = 'block min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 py-2 text-ink-950 focus-visible:outline-2 focus-visible:outline-emerald-600';
type Field = { name: string; required?: boolean; type?: 'email' | 'tel'; maxLength?: number; pattern?: string; inputMode?: 'numeric' };
const commonFields: Field[] = [
  { name: 'name' }, { name: 'email', type: 'email', maxLength: 254 },
  { name: 'gsmNumber', type: 'tel', pattern: '\\+[1-9][0-9]{7,14}', maxLength: 16 },
  { name: 'iban', pattern: '[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}', maxLength: 34 },
];
const identity: Field = { name: 'identityNumber', inputMode: 'numeric' };
const tax: Field = { name: 'taxNumber', inputMode: 'numeric' };
const company: Field[] = [{ name: 'legalCompanyTitle' }, { name: 'taxOffice' }];
const legalFields: Record<EnrollmentType, Field[]> = {
  PERSONAL: [{ name: 'contactName' }, { name: 'contactSurname' }, identity],
  PRIVATE_COMPANY: [...company, { ...identity, required: false }, { ...tax, required: false }],
  LIMITED_OR_JOINT_STOCK_COMPANY: [...company, tax],
};

function Enrollment({ principalId, vendorId }: { principalId: string; vendorId: string }) {
  const { t } = useTranslation();
  const { vendor } = useVendorAccess();
  const principal = usePrincipal();
  const enrollment = useSandboxEnrollment(vendor, principal);
  const [type, setType] = useState<EnrollmentType>('PERSONAL');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function save(form?: HTMLFormElement) {
    if (request.current) return;
    const abort = new AbortController();
    request.current = abort;
    setSaving(true);
    setError(null);
    try {
      const fields = form && Object.fromEntries(Array.from(new FormData(form), ([key, value]) => [key, String(value).trim()]).filter(([, value]) => value));
      await api<EnrollmentStatus>(form ? enrollmentEndpoint : `${enrollmentEndpoint}/recheck`, {
        method: form ? 'PUT' : 'POST', body: form ? { ...fields, type } : undefined, signal: abort.signal,
        headers: { 'X-Commerce-Vendor-Id': vendorId }, principalScope: { id: principalId, vendorId },
      });
      form?.reset();
      await enrollment.refetch();
    } catch (caught) {
      if (abort.signal.aborted) return;
      const code = isApiError(caught) ? caught.code : null;
      if (code === 'COMMERCE_ENROLLMENT_INVALID') {
        setError('commerce.enrollment.invalid');
      } else {
        setError('commerce.enrollment.saveError');
        // The enrollment may have been saved even if its response never reached the browser.
        if (form && code !== 'STEP_UP_REQUIRED' && code !== 'STEP_UP_APP_UPDATE') {
          form.reset();
          const refreshed = await enrollment.refetch();
          if (!abort.signal.aborted && refreshed.data && refreshed.data.state !== 'NOT_STARTED') setError(null);
        }
      }
    } finally {
      request.current = null;
      if (!abort.signal.aborted) setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(event.currentTarget);
  }

  const status = enrollment.data;
  return <section className="mx-auto max-w-2xl space-y-4">
    <Link to="/vendor/orders" className="text-sm font-semibold underline">{t('commerce.orders')}</Link>
    <h1 className="text-2xl font-semibold">{t('commerce.enrollment.title')}</h1>
    {enrollment.isPending ? <p role="status">{t('common.loading')}</p> : enrollment.isError || !status ? (
      <p role="alert">{t('commerce.enrollment.unavailable')}</p>
    ) : <div className="space-y-4 rounded-xl border border-ink-200 bg-white p-4 sm:p-6">
      <p role="status">{t(`commerce.enrollment.states.${status.state}`)}</p>
      {status.legalType && typeOptions.some((value) => value === status.legalType) && <p>{t(`commerce.enrollment.types.${status.legalType}`)}</p>}
      {status.state === 'NOT_STARTED' && <form autoComplete="off" onSubmit={submit} className="space-y-4">
        <p className="text-sm text-ink-700">{t('commerce.enrollment.sandboxNotice')}</p>
        <fieldset disabled={saving || enrollment.isFetching} className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 sm:col-span-2"><span>{t('commerce.enrollment.legalType')}</span>
            <select className={control} value={type} onChange={(event) => setType(event.target.value as EnrollmentType)}>
              {typeOptions.map((value) => <option value={value} key={value}>{t(`commerce.enrollment.types.${value}`)}</option>)}
            </select>
          </label>
          {[...commonFields, ...legalFields[type]].map(({ name, required = true, maxLength = 250, ...input }) => <label key={name} className="space-y-1">
            <span>{t(`commerce.enrollment.fields.${name}`)}{required ? '' : ` (${t('commerce.enrollment.optional')})`}</span>
            <input autoComplete="off" className={control} name={name} required={required} maxLength={maxLength} {...input} />
          </label>)}
          <label className="space-y-1 sm:col-span-2"><span>{t('commerce.enrollment.fields.address')}</span>
            <textarea autoComplete="off" className={control} name="address" required maxLength={500} rows={3} />
          </label>
          <Button type="submit" loading={saving} className="justify-self-start sm:col-span-2">{t('commerce.enrollment.submit')}</Button>
        </fieldset>
      </form>}
      {(status.state === 'SUBMITTING' || status.state === 'RECONCILING') && <Button loading={saving} disabled={enrollment.isFetching} onClick={() => void save()}>
        {t('commerce.enrollment.recheck')}
      </Button>}
      {status.state === 'ACTIVE' && <VendorBankChange id={principalId} vendorId={vendorId} />}
      {error && <p role="alert" className="text-danger-600">{t(error)}</p>}
    </div>}
  </section>;
}

export function VendorSandboxEnrollmentPage() {
  const { vendor } = useVendorAccess();
  const principal = usePrincipal();
  if (!vendor.commerceAvailable || vendor.status !== 'APPROVED' || vendor.memberRole !== 'OWNER' || principal?.role !== 'VENDOR_USER' || principal.vendorId !== vendor.id) {
    return <Navigate to="/vendor" replace />;
  }
  return <Enrollment key={`${principal.id}:${vendor.id}`} principalId={principal.id} vendorId={vendor.id} />;
}
