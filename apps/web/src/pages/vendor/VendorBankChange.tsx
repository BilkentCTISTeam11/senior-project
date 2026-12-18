import { type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { enrollmentEndpoint } from '../../vendor/sandbox-enrollment';

type Status = ApiPaths['/api/v1/vendor/commerce/submerchant/bank-change']['get']['responses'][200]['content']['application/json'];
const endpoint = `${enrollmentEndpoint}/bank-change`;

export function VendorBankChange({ id, vendorId }: { id: string; vendorId: string }) {
  const { t } = useTranslation();
  const status = useQuery({
    queryKey: ['sandbox-payout-bank', id, vendorId],
    queryFn: ({ signal }) => api<Status>(endpoint, { signal, cache: 'no-store', principalScope: { id, vendorId } }),
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always',
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const requestKey = useRef<string | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function save(form?: HTMLFormElement) {
    if (request.current || !status.isSuccess || status.isFetching) return;
    if (form ? !status.data.canSubmit : !status.data.canRecheck) return;
    const abort = new AbortController();
    request.current = abort;
    setSaving(true);
    setError(null);
    try {
      const headers = { 'X-Commerce-Vendor-Id': vendorId };
      await api<Status>(form ? endpoint : `${endpoint}/recheck`, {
        method: 'POST', headers: form ? { ...headers, 'Idempotency-Key': requestKey.current ??= crypto.randomUUID() } : headers,
        ...(form ? { body: { iban: String(new FormData(form).get('iban') ?? '').toUpperCase() } } : {}),
        signal: abort.signal, cache: 'no-store', principalScope: { id, vendorId },
      });
      form?.reset();
      requestKey.current = null;
      await status.refetch();
    } catch (caught) {
      if (abort.signal.aborted) return;
      if (isApiError(caught) && caught.code === 'COMMERCE_BANK_IBAN_INVALID') {
        setError('commerce.bankChange.invalid');
      } else {
        form?.reset();
        requestKey.current = null;
        const refreshed = await status.refetch();
        if (!abort.signal.aborted && (refreshed.isError || !refreshed.data?.canRecheck)) setError('commerce.bankChange.error');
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

  if (!status.isSuccess || (!status.data.canSubmit && !status.data.canRecheck && status.data.state !== 'VERIFIED')) return null;
  return <section className="space-y-3 border-t border-ink-200 pt-4">
    <h2 className="font-semibold">{t('commerce.bankChange.title')}</h2>
    {status.data.state !== 'NOT_STARTED' && <p role="status">{t(`commerce.bankChange.states.${status.data.state}`)}</p>}
    {status.data.canSubmit && <form autoComplete="off" onSubmit={submit} className="space-y-3">
      <p className="text-sm text-ink-700">{t('commerce.bankChange.notice')}</p>
      <label className="block space-y-1">
        <span>{t('commerce.bankChange.iban')}</span>
        <input autoComplete="off" name="iban" required minLength={26} maxLength={26} pattern="[Tt][Rr][0-9]{24}"
          onInput={() => { requestKey.current = null; }}
          className="block min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 py-2" />
      </label>
      <Button type="submit" disabled={status.isFetching} loading={saving}>{t('commerce.bankChange.submit')}</Button>
    </form>}
    {status.data.canRecheck && <Button type="button" variant="secondary" disabled={status.isFetching} loading={saving} onClick={() => void save()}>
      {t('commerce.bankChange.recheck')}
    </Button>}
    {error && <p role="alert" className="text-danger-600">{t(error)}</p>}
  </section>;
}
