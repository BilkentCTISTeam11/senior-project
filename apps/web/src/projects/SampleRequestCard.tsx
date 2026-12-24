import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { isApiError } from '../api/client';
import { useMe } from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field, type FieldProps } from '../components/ui/Field';
import { cn } from '../lib/cn';
import { toErrorText } from '../lib/errorText';
import type { ProjectDetail } from './projects.api';
import { SampleStatePill, sampleNames } from './SampleStatePill';
import { removeFromSampleList, sampleLineKey, useSampleList } from './sampleList.store';
import {
  fetchSampleRequests,
  sampleRequestsKey,
  useCancelSamplePart,
  useSamplePreview,
  useSampleRequests,
  useSendSampleRequest,
  type SamplePart,
  type SampleRequest,
} from './sampleRequests.api';

const heading = 'text-sm font-semibold text-ink-950 focus:outline-none';
const link = 'text-sm font-semibold text-emerald-700 hover:underline';

/** The key of the last send and what it was for: the same samples to the same address go out with the same key, anything else with a new one. */
type Attempt = { content: string; key: string } | null;

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): "Numune talepleri". The samples collected on product pages, grouped by seller,
 * go out with one click and one delivery address; below are the sent requests per seller. With the feature off, or without Pro tools, the
 * card is there only for requests that already exist.
 */
export function SampleRequestCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const { hash, key: visit } = useLocation();
  const userId = useAuthStore((s) => s.principal?.id);
  const me = useMe();
  const requests = useSampleRequests(project.id);
  const section = useRef<HTMLElement>(null);
  const noticeBox = useRef<HTMLDivElement>(null);
  const attemptRef = useRef<Attempt>(null);
  /** An object, so that the same text twice in a row is a new message. */
  const [notice, setNotice] = useState<{ text: string } | null>(null);

  const canSend =
    userId !== undefined &&
    project.features?.sampleRequests === true &&
    me.data?.entitlements.proTools === true;
  const sent = requests.data ?? [];
  const visible = canSend || sent.length > 0;

  // "Listeyi aç" on a product page links here; the router does not scroll to an anchor itself.
  useEffect(() => {
    if (!visible || hash !== '#numune') return;
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView?.({ block: 'start' });
  }, [visible, hash, visit]);
  // The button that was pressed is gone after a send or a cancel.
  useEffect(() => {
    if (notice) noticeBox.current?.focus();
  }, [notice]);

  if (!visible) return null;
  return (
    <section
      ref={section}
      id="numune"
      tabIndex={-1}
      aria-label={t('projects.samples.title')}
      className="scroll-mt-20 focus:outline-none"
      data-testid="project-samples"
    >
      <Card className="space-y-4 p-4">
        <div>
          <SectionLabel>{t('projects.samples.title')}</SectionLabel>
          {canSend && <p className="mt-1 text-sm text-ink-500">{t('projects.samples.hint')}</p>}
        </div>
        {notice && (
          <div
            ref={noticeBox}
            tabIndex={-1}
            className="focus:outline-none"
            data-testid="sample-notice"
          >
            <Alert tone="success">{notice.text}</Alert>
          </div>
        )}
        {canSend && (
          <SampleForm
            key={userId}
            projectId={project.id}
            userId={userId}
            attemptRef={attemptRef}
            onSent={(text) => setNotice({ text })}
            onEdit={() => setNotice(null)}
          />
        )}
        {requests.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
        {requests.isError && (
          <Alert tone="danger">
            {t('projects.samples.loadFailed')}
            <Button
              size="sm"
              variant="secondary"
              className="ml-2"
              onClick={() => void requests.refetch()}
            >
              {t('common.retry')}
            </Button>
          </Alert>
        )}
        {sent.length > 0 && (
          <SentRequests
            projectId={project.id}
            requests={sent}
            onCancelled={(request) => {
              // A form whose send got lost must not repeat the key of the request that was cancelled.
              if (attemptRef.current?.key === request.requestKey) attemptRef.current = null;
              setNotice({ text: t('projects.samples.cancelled') });
            }}
          />
        )}
      </Card>
    </section>
  );
}

const FIELDS = ['recipientName', 'phone', 'addressLine', 'district', 'city'] as const;
type AddressField = (typeof FIELDS)[number];
const NO_ADDRESS: Record<AddressField, string> = {
  recipientName: '',
  phone: '',
  addressLine: '',
  district: '',
  city: '',
};
const FIELD_PROPS: Record<
  AddressField,
  Pick<FieldProps, 'maxLength' | 'autoComplete' | 'type' | 'className'>
> = {
  recipientName: { maxLength: 120, autoComplete: 'shipping name' },
  phone: { maxLength: 20, autoComplete: 'shipping tel', type: 'tel' },
  addressLine: {
    maxLength: 300,
    autoComplete: 'shipping street-address',
    className: 'sm:col-span-2',
  },
  district: { maxLength: 80, autoComplete: 'shipping address-level2' },
  city: { maxLength: 80, autoComplete: 'shipping address-level1' },
};
/** As the API: each given field needs a letter or a digit. */
const invalid = (field: AddressField, value: string) =>
  field === 'phone' && value.trim() === '' ? false : !/[\p{L}\p{N}]/u.test(value);

type Problem = { kind: 'text'; text: string } | { kind: 'wasCancelled' } | { kind: 'outdated' };

function SampleForm({
  projectId,
  userId,
  attemptRef,
  onSent,
  onEdit,
}: {
  projectId: string;
  userId: string;
  attemptRef: RefObject<Attempt>;
  onSent: (text: string) => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const principal = useAuthStore((s) => s.principal);
  const items = useSampleList(userId, projectId);
  const preview = useSamplePreview(projectId, items);
  const send = useSendSampleRequest(projectId, principal);
  const [address, setAddress] = useState(NO_ADDRESS);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const problemBox = useRef<HTMLDivElement>(null);
  const inputs = useRef<Partial<Record<AddressField, HTMLInputElement | null>>>({});
  const { reset } = send;
  // The send button was disabled while it waited, so it has lost the focus.
  useEffect(() => {
    if (problem) problemBox.current?.focus();
  }, [problem]);

  const onList = new Set(items.map(sampleLineKey));
  const vendors = (preview.data?.vendors ?? [])
    .map((v) => ({ ...v, items: v.items.filter((i) => onList.has(sampleLineKey(i))) }))
    .filter((v) => v.items.length > 0);
  const refused = (preview.data?.refused ?? []).filter((r) => onList.has(sampleLineKey(r)));
  const known = new Set([...vendors.flatMap((v) => v.items), ...refused].map(sampleLineKey));
  const unchecked = items.filter((i) => !known.has(sampleLineKey(i)));
  const ready = vendors.length > 0 && refused.length === 0 && unchecked.length === 0;

  const remove = (lines: string[]) => {
    onEdit();
    setProblem(null);
    removeFromSampleList(userId, projectId, lines);
    listHeading.current?.focus();
  };

  /** The request is with the sellers: nothing of it stays in the form. */
  const arrived = (request: SampleRequest, lines: string[], text: string) => {
    attemptRef.current = null;
    reset();
    setAddress(NO_ADDRESS);
    setChecked(false);
    qc.setQueryData<SampleRequest[]>(
      sampleRequestsKey(projectId),
      (old) => old && [request, ...old.filter((r) => r.id !== request.id)],
    );
    void qc.invalidateQueries({ queryKey: sampleRequestsKey(projectId) });
    void qc.invalidateQueries({ queryKey: ['inquiries'] });
    removeFromSampleList(userId, projectId, lines);
    onSent(text);
  };

  const submit = async () => {
    if (busy || !ready) return;
    setChecked(true);
    const wrong = FIELDS.find((field) => invalid(field, address[field]));
    if (wrong) {
      inputs.current[wrong]?.focus();
      return;
    }
    const lines = items.map(sampleLineKey);
    const { phone, ...required } = address;
    const content = JSON.stringify([[...lines].sort(), address]);
    if (attemptRef.current?.content !== content)
      attemptRef.current = { content, key: crypto.randomUUID() };
    const { key } = attemptRef.current;
    const cancelledBefore = (request: SampleRequest) =>
      request.parts.length > 0 && request.parts.every((p) => p.outcome === 'CANCELLED');
    onEdit();
    setProblem(null);
    setBusy(true);
    try {
      const { replayed, ...request } = await send.mutateAsync({
        requestKey: key,
        items: [...items],
        address: { ...required, ...(phone.trim() ? { phone } : {}) },
      });
      if (replayed && cancelledBefore(request)) setProblem({ kind: 'wasCancelled' });
      else arrived(request, lines, t('projects.samples.sent', { count: request.parts.length }));
    } catch (error) {
      if (isApiError(error) && error.statusCode < 500) {
        if (error.code === 'REQUEST_KEY_REUSED') attemptRef.current = null;
        if (error.code === 'SAMPLES_CHANGED') await preview.refetch(); // marks the refused lines
        setProblem(
          error.code === 'NOTICE_OUTDATED'
            ? { kind: 'outdated' }
            : { kind: 'text', text: toErrorText(t, error, 'projects.samples') },
        );
        return;
      }
      // No answer: the request may have arrived. Its key tells.
      const found = await qc
        .fetchQuery({
          queryKey: sampleRequestsKey(projectId),
          queryFn: () => fetchSampleRequests(projectId),
          staleTime: 0,
        })
        .then((all) => all.find((r) => r.requestKey === key) ?? null)
        .catch(() => undefined);
      if (found && cancelledBefore(found)) setProblem({ kind: 'wasCancelled' });
      else if (found) arrived(found, lines, t('projects.samples.arrived'));
      else
        setProblem({
          kind: 'text',
          text: t(found === null ? 'projects.samples.notArrived' : 'projects.samples.unknown'),
        });
    } finally {
      setBusy(false);
    }
  };

  const edit = (field: AddressField, value: string) => {
    onEdit();
    setProblem(null);
    setAddress((current) => ({ ...current, [field]: value }));
  };
  const name = (item: { productName: string; variantName: string | null }) =>
    `${item.productName} · ${item.variantName ?? t('projects.samples.standard')}`;
  const removeButton = (line: string, label: string) => (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="shrink-0"
      disabled={busy}
      aria-label={t('projects.samples.removeItem', { name: label })}
      onClick={() => remove([line])}
    >
      {t('projects.samples.remove')}
    </Button>
  );
  const row = 'flex items-center justify-between gap-2 py-1 pl-3 pr-1 text-sm';

  return (
    <form
      className="space-y-3"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void submit();
      }}
      data-testid="sample-form"
    >
      <h3 ref={listHeading} tabIndex={-1} className={heading}>
        {t('projects.samples.list')}
      </h3>
      {items.length === 0 && (
        <p className="text-sm text-ink-500">
          {t('projects.samples.empty')}{' '}
          <Link to="/search" className={link}>
            {t('projects.samples.browse')}
          </Link>
        </p>
      )}
      {vendors.map((v) => (
        <section
          key={v.vendorSlug}
          className="rounded-xl border border-ink-200 bg-white"
          data-testid="sample-vendor"
        >
          <p className="border-b border-ink-200 px-3 py-2 text-sm font-semibold">{v.vendorName}</p>
          <ul className="divide-y divide-ink-200">
            {v.items.map((item) => (
              <li key={sampleLineKey(item)} className={row}>
                <span className="min-w-0 break-words">{name(item)}</span>
                {removeButton(sampleLineKey(item), name(item))}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {refused.length > 0 && (
        <section
          className="rounded-xl border border-warning-600/30 bg-white"
          data-testid="sample-refused"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 px-3 py-2">
            <p className="text-sm font-semibold text-warning-700">
              {t('projects.samples.refusedTitle')}
            </p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => remove(refused.map(sampleLineKey))}
            >
              {t('projects.samples.removeRefused')}
            </Button>
          </div>
          <ul className="divide-y divide-ink-200">
            {refused.map((r) => {
              const line = sampleLineKey(r);
              const label = name(items.find((i) => sampleLineKey(i) === line)!);
              return (
                <li key={line} className={row}>
                  <span className="min-w-0 break-words">
                    {label}
                    <span className="block text-xs text-ink-500">
                      {r.vendorName && `${r.vendorName} · `}
                      {t(`projects.samples.reason.${r.reason}`)}
                    </span>
                  </span>
                  {removeButton(line, label)}
                </li>
              );
            })}
          </ul>
          <p className="border-t border-ink-200 px-3 py-2 text-xs text-ink-500">
            {t('projects.samples.refusedHint')}
          </p>
        </section>
      )}
      {unchecked.length > 0 && (
        <ul
          className="divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white"
          data-testid="sample-unchecked"
        >
          {unchecked.map((item) => (
            <li key={sampleLineKey(item)} className={row}>
              <span className="min-w-0 break-words">{name(item)}</span>
              {removeButton(sampleLineKey(item), name(item))}
            </li>
          ))}
        </ul>
      )}
      {items.length > 0 && preview.isFetching && unchecked.length > 0 && (
        <p role="status" className="text-sm text-ink-500">
          {t('projects.samples.checking')}
        </p>
      )}
      {items.length > 0 && preview.isError && !preview.isFetching && (
        <Alert tone="danger">
          {toErrorText(t, preview.error, 'projects.samples')}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="ml-2"
            onClick={() => void preview.refetch()}
          >
            {t('common.retry')}
          </Button>
        </Alert>
      )}
      {items.length > 0 && (
        <>
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
            <legend className={cn(heading, 'mb-2')}>{t('projects.samples.address.title')}</legend>
            {FIELDS.map((field) => (
              <Field
                key={field}
                ref={(node) => {
                  inputs.current[field] = node;
                }}
                {...FIELD_PROPS[field]}
                name={field}
                label={t(`projects.samples.address.${field}`)}
                hint={
                  field === 'phone'
                    ? t('projects.samples.address.phoneHint')
                    : field === 'addressLine'
                      ? t('projects.samples.address.addressHint')
                      : undefined
                }
                error={
                  checked && invalid(field, address[field])
                    ? t('projects.samples.address.required')
                    : undefined
                }
                aria-required={field !== 'phone'}
                value={address[field]}
                onChange={(e) => edit(field, e.target.value)}
              />
            ))}
          </fieldset>
          <p className="text-xs text-ink-500" data-testid="sample-address-notice">
            {t('projects.samples.notice')} {t('projects.samples.noticeDetails')}{' '}
            <Link to="/privacy" target="_blank" rel="noopener noreferrer" className="underline">
              {t('projects.samples.noticeLink')}
            </Link>
            .
          </p>
          {preview.data?.professional && ready && (
            <p className="text-xs text-emerald-700">{t('projects.quote.professionalNote')}</p>
          )}
        </>
      )}
      {problem && (
        <div ref={problemBox} tabIndex={-1} className="focus:outline-none">
          <Alert tone="danger">
            {problem.kind === 'text'
              ? problem.text
              : t(
                  problem.kind === 'outdated'
                    ? 'projects.samples.errors.NOTICE_OUTDATED'
                    : 'projects.samples.wasCancelled',
                )}
            {problem.kind === 'outdated' && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="ml-2"
                onClick={() => window.location.reload()}
              >
                {t('projects.samples.reload')}
              </Button>
            )}
            {problem.kind === 'wasCancelled' && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="ml-2"
                onClick={() => {
                  attemptRef.current = null;
                  void submit();
                }}
              >
                {t('projects.samples.sendAsNew')}
              </Button>
            )}
          </Alert>
        </div>
      )}
      {items.length > 0 && (
        <Button
          type="submit"
          className="h-auto min-h-12 py-2 max-sm:w-full"
          loading={busy}
          disabled={!ready}
          data-testid="sample-send"
        >
          {ready
            ? t('projects.samples.send', {
                vendors: t('projects.samples.sendVendors', { count: vendors.length }),
                samples: t('projects.samples.sendSamples', { count: items.length }),
              })
            : t('projects.samples.button.ask')}
        </Button>
      )}
    </form>
  );
}

function SentRequests({
  projectId,
  requests,
  onCancelled,
}: {
  projectId: string;
  requests: SampleRequest[];
  onCancelled: (request: SampleRequest) => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className="space-y-3" data-testid="sample-requests">
      <h3 className={heading}>{t('projects.samples.sentTitle')}</h3>
      {requests.map((r) => (
        <section key={r.id} className="rounded-xl border border-ink-200 bg-white">
          <p className="border-b border-ink-200 px-3 py-2 text-xs text-ink-500">
            {t('projects.samples.sentAt', {
              date: new Date(r.createdAt).toLocaleString(i18n.language),
            })}
          </p>
          <ul className="divide-y divide-ink-200">
            {r.parts.map((part) => (
              <Part
                key={part.id}
                projectId={projectId}
                part={part}
                onCancelled={() => onCancelled(r)}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Part({
  projectId,
  part,
  onCancelled,
}: {
  projectId: string;
  part: SamplePart;
  onCancelled: () => void;
}) {
  const { t, i18n } = useTranslation();
  const cancel = useCancelSamplePart(projectId);
  const [asking, setAsking] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const failure = useRef<HTMLDivElement>(null);
  const open = part.closedAt === null;
  // Refused because the request had already ended: its button goes with the next load, and the focus with it.
  useEffect(() => {
    if (!open && document.activeElement === document.body) failure.current?.focus();
  }, [open]);
  const confirm = () =>
    cancel.mutate(part.id, {
      onSuccess: onCancelled,
      onError: () => cancelButton.current?.focus(),
      onSettled: () => setAsking(false),
    });
  return (
    <li className="space-y-2 px-3 py-2" data-testid="sample-part">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="break-words font-semibold">{part.vendorName}</p>
          <p className="break-words text-sm text-ink-700">{sampleNames(part.items)}</p>
          {open && (
            <p className="text-xs text-ink-500">
              {t('projects.samples.expires', {
                date: new Date(part.expiresAt).toLocaleDateString(i18n.language),
              })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <SampleStatePill part={part} />
          <Link to={`/messages/${part.threadId}`} className={link}>
            {t('projects.samples.openThread')}
          </Link>
          {open && (
            <Button
              ref={cancelButton}
              size="sm"
              variant="ghost"
              aria-expanded={asking}
              aria-label={t('projects.samples.cancelPart', { vendor: part.vendorName })}
              onClick={() => setAsking(true)}
            >
              {t('projects.samples.cancel')}
            </Button>
          )}
        </div>
      </div>
      {open && asking && (
        <Alert tone="danger">
          <p>{t('projects.samples.cancelAsk', { vendor: part.vendorName })}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="danger" loading={cancel.isPending} onClick={confirm}>
              {t('projects.samples.cancelYes')}
            </Button>
            <Button
              autoFocus
              size="sm"
              variant="secondary"
              disabled={cancel.isPending}
              onClick={() => {
                setAsking(false);
                cancelButton.current?.focus();
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </Alert>
      )}
      {cancel.isError && (
        <div ref={failure} tabIndex={-1} className="focus:outline-none">
          <Alert tone="danger">{toErrorText(t, cancel.error, 'projects.samples')}</Alert>
        </div>
      )}
    </li>
  );
}
