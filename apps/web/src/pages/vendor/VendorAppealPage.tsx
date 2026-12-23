import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { NoticeBanner } from '../../components/ui/NoticeBanner';
import { showToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import {
  type AppealStatus,
  fetchAppealDocumentLink,
  useAppeal,
  useRemoveAppealDocument,
  useSaveAppeal,
  useSubmitAppeal,
  useUploadAppealDocument,
} from '../../vendor/account.api';
import { InfoRow } from '../../vendor/components/InquiryContextPanel';
import { Panel } from '../../vendor/components/ReviewParts';
import { toErrorText } from '../../lib/errorText';
import { openLater } from '../../lib/openLater';

const STEPS: AppealStatus[] = ['SUBMITTED', 'IN_REVIEW', 'ACCEPTED'];
const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024)).toLocaleString()} KB`;

/**
 * V30 Hesap Kararı ve İtiraz [FR-ADM-01]: what was decided about the account and why, then an appeal with
 * documents that the Renoda team answers. Available in every account status, to the account owner only.
 */
export function VendorAppealPage() {
  const { t, i18n } = useTranslation();
  const { isOwner } = useVendorAccess();
  const query = useAppeal();
  const save = useSaveAppeal();
  const upload = useUploadAppealDocument();
  const removeDoc = useRemoveAppealDocument();
  // Files are removed by position: a second click before the new list is there would remove the next file.
  const removing = useRef(false);
  const removeAt = (index: number) => {
    if (removing.current) return;
    removing.current = true;
    removeDoc.mutate(index, { onSettled: () => (removing.current = false) });
  };
  const submit = useSubmitAppeal();
  const picker = useRef<HTMLInputElement>(null);
  const data = query.data;
  const appeal = data?.appeal ?? null;
  const [edited, setEdited] = useState<string | null>(null);
  const message = edited ?? appeal?.message ?? '';
  const setMessage = setEdited;
  const [dragging, setDragging] = useState(false);

  const editable = Boolean(data?.canAppeal || appeal?.status === 'DRAFT');
  const date = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString(i18n.language, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })
      : '—';
  const errorOf = (error: unknown) =>
    isApiError(error)
      ? toErrorText(t, error, 'vendorAppeal')
      : t('common.error');

  if (!isOwner)
    return (
      <div className="mx-auto max-w-xl space-y-4 py-10">
        <Alert tone="info">{t('vendorAppeal.ownerOnly')}</Alert>
        <Link to="/vendor" className="text-sm font-semibold text-emerald-600 hover:underline">
          {t('vendorPortal.blocked.back')}
        </Link>
      </div>
    );

  if (query.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (query.isError || !data)
    return (
      <div className="space-y-3" role="alert">
        <Alert tone="danger">{t('common.error')}</Alert>
        <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
          {t('common.retry')}
        </Button>
      </div>
    );

  const tone =
    data.status === 'APPROVED' ? 'success' : data.status === 'PENDING' ? 'warning' : 'danger';
  const step = appeal
    ? STEPS.indexOf(appeal.status === 'REJECTED' ? 'ACCEPTED' : appeal.status)
    : -1;

  const addFile = (file: File | undefined) => {
    if (file && editable) upload.mutate(file);
  };
  const saveDraft = () =>
    save.mutate(message, {
      onSuccess: () => {
        setEdited(null);
        showToast(t('vendorAppeal.draftSaved'));
      },
    });
  const send = () =>
    save.mutate(message, {
      onSuccess: () =>
        submit.mutate(undefined, {
          onSuccess: () => {
            setEdited(null);
            showToast(t('vendorAppeal.sent'));
          },
        }),
    });
  const tooShort = message.trim().length < data.minMessage;

  return (
    <section className="space-y-4">
      <div className="min-w-0">
        <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
          {t('vendorAppeal.title')}
        </h1>
        <p className="text-sm text-ink-500">{t('vendorAppeal.subtitle')}</p>
      </div>

      <NoticeBanner tone={tone}>
        <div className="space-y-0.5">
          <p className="text-base font-semibold">{t(`vendorAppeal.state.${data.status}`)}</p>
          {data.decisionReason && (
            <p className="font-normal">
              {t('vendorAppeal.reason')}: {data.decisionReason}
            </p>
          )}
          {data.decidedAt && <p className="text-xs font-normal">{date(data.decidedAt)}</p>}
        </div>
      </NoticeBanner>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="space-y-4">
          <Panel title={t('vendorAppeal.details')}>
            <InfoRow label={t('vendorAppeal.decisionDate')} value={date(data.decidedAt)} />
            <InfoRow label={t('vendorAppeal.decisionReason')} value={data.decisionReason ?? '—'} />
            <InfoRow
              label={t('vendorAppeal.window')}
              value={
                data.deadlineAt
                  ? t('vendorAppeal.windowValue', {
                      days: data.windowDays,
                      date: date(data.deadlineAt),
                    })
                  : '—'
              }
            />
          </Panel>
          <Panel title={t('vendorAppeal.history')}>
            <ol
              className="relative space-y-4 border-l border-ink-200 pl-5"
              data-testid="appeal-history"
            >
              {data.history.map((event, index) => (
                <li key={`${event.kind}-${index}`} className="relative">
                  <span
                    className="absolute -left-[26px] top-1.5 size-2.5 rounded-full bg-emerald-500"
                    aria-hidden
                  />
                  <p className="text-sm font-semibold text-ink-950">
                    {t(`vendorAppeal.event.${event.kind}`)}
                  </p>
                  <p className="text-xs text-ink-500">{date(event.at)}</p>
                  {event.note && <p className="mt-0.5 text-xs text-ink-700">{event.note}</p>}
                </li>
              ))}
            </ol>
          </Panel>
        </div>

        <Panel title={t('vendorAppeal.form')}>
          {!data.canAppeal && !appeal && (
            <Alert tone="info">
              {data.status === 'APPROVED' || data.status === 'PENDING'
                ? t('vendorAppeal.nothingToAppeal')
                : t('vendorAppeal.windowClosed', { days: data.windowDays })}
            </Alert>
          )}

          {appeal && appeal.status !== 'DRAFT' && (
            <div className="mb-4 space-y-3">
              <ol
                className="flex flex-wrap items-center gap-2 rounded-xl bg-ink-50 px-4 py-3 text-sm font-semibold"
                aria-label={t('vendorAppeal.progress')}
              >
                {STEPS.map((s, index) => (
                  <li
                    key={s}
                    className={cn(
                      'flex items-center gap-2',
                      index <= step ? 'text-emerald-600' : 'text-ink-500',
                    )}
                  >
                    {index > 0 && <span aria-hidden>→</span>}
                    {s === 'ACCEPTED' && appeal.status === 'REJECTED'
                      ? t('vendorAppeal.step.REJECTED')
                      : t(`vendorAppeal.step.${s}`)}
                  </li>
                ))}
              </ol>
              {appeal.decisionNote && (
                <Alert tone={appeal.status === 'ACCEPTED' ? 'success' : 'danger'}>
                  {t('vendorAppeal.teamNote')}: {appeal.decisionNote}
                </Alert>
              )}
            </div>
          )}

          {(data.canAppeal || appeal) && (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="appeal-message"
                  className="mb-1.5 block text-xs font-semibold text-ink-500"
                >
                  {t('vendorAppeal.message')}
                </label>
                <textarea
                  id="appeal-message"
                  rows={6}
                  maxLength={4000}
                  value={message}
                  disabled={!editable}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder={t('vendorAppeal.messagePlaceholder')}
                  className="w-full rounded-xl border border-ink-200 bg-white px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:bg-ink-50"
                />
                <p className="mt-1 text-xs text-ink-500">
                  {t('vendorAppeal.minHint', {
                    min: data.minMessage,
                    count: message.trim().length,
                  })}
                </p>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-ink-500">
                  {t('vendorAppeal.documents')}
                </p>
                {editable && (
                  <div
                    onDragOver={(event) => {
                      event.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragging(false);
                      addFile(event.dataTransfer.files[0]);
                    }}
                    className={cn(
                      'flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-7 text-center text-sm',
                      dragging
                        ? 'border-emerald-500 bg-emerald-100/50'
                        : 'border-ink-300 bg-ink-50',
                    )}
                  >
                    <p className="text-ink-700">{t('vendorAppeal.drop')}</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      loading={upload.isPending}
                      disabled={(appeal?.documents.length ?? 0) >= data.maxDocuments}
                      onClick={() => picker.current?.click()}
                    >
                      {t('vendorAppeal.choose')}
                    </Button>
                    <input
                      ref={picker}
                      type="file"
                      hidden
                      accept="application/pdf,image/jpeg,image/png"
                      onChange={(event) => {
                        addFile(event.target.files?.[0]);
                        event.target.value = '';
                      }}
                    />
                    <p className="text-xs text-ink-500">
                      {t('vendorAppeal.limits', { max: data.maxDocuments })}
                    </p>
                  </div>
                )}
                {upload.isError && (
                  <p className="mt-2 text-xs text-danger-600">{errorOf(upload.error)}</p>
                )}
                {removeDoc.isError && (
                  <p className="mt-2 text-xs text-danger-600" role="alert">
                    {t('vendorDocuments.errors.remove')}
                  </p>
                )}
                <ul className="mt-2 space-y-1.5">
                  {appeal?.documents.map((doc, index) => (
                    <li
                      key={`${doc.name}-${index}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-ink-200 px-3 py-2 text-sm"
                    >
                      <button
                        type="button"
                        onClick={() => openLater(fetchAppealDocumentLink(appeal.id, index))}
                        className="min-w-0 truncate text-left font-medium text-emerald-600 hover:underline"
                      >
                        {doc.name}
                      </button>
                      <span className="flex shrink-0 items-center gap-3 text-xs text-ink-500">
                        {kb(doc.size)}
                        {editable && (
                          <button
                            type="button"
                            className="font-semibold text-danger-600 hover:underline disabled:opacity-50"
                            disabled={removeDoc.isPending}
                            onClick={() => removeAt(index)}
                            aria-label={t('vendorAppeal.removeDoc', { name: doc.name })}
                          >
                            {t('vendorAppeal.remove')}
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {(save.isError || submit.isError) && (
                <Alert tone="danger">{errorOf(save.error ?? submit.error)}</Alert>
              )}

              {editable && (
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={save.isPending && !submit.isPending}
                    onClick={saveDraft}
                  >
                    {t('vendorAppeal.saveDraft')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={tooShort}
                    loading={submit.isPending}
                    onClick={send}
                  >
                    {t('vendorAppeal.submit')}
                  </Button>
                </div>
              )}
              {appeal?.status === 'SUBMITTED' || appeal?.status === 'IN_REVIEW' ? (
                <p className="text-xs text-ink-500">{t('vendorAppeal.waiting')}</p>
              ) : null}
            </div>
          )}
        </Panel>
      </div>
    </section>
  );
}
