import { ArrowLeft, FileText } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate } from 'react-router';
import { isApiError } from '../api/client';
import { usePrincipal } from '../auth/auth.store';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Field } from '../components/ui/Field';
import { openLater } from '../lib/openLater';
import {
  fetchProfessionalDocumentLink,
  type OwnProfessionalProfile,
  PROFESSIONAL_TITLES,
  type ProfessionalTitle,
  useOwnProfessional,
  useRemoveProfessionalDocument,
  useSubmitProfessional,
  useUploadProfessionalDocument,
  useWithdrawProfessional,
} from '../professional/professional.api';
import { VerifiedProfessionalBadge } from '../professional/VerifiedProfessionalBadge';

const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

interface Draft {
  title: ProfessionalTitle | '';
  officeName: string;
  city: string;
  registrationNo: string;
  websiteUrl: string;
}

const draftOf = (p: OwnProfessionalProfile | null | undefined): Draft => ({
  title: p?.title ?? '',
  officeName: p?.officeName ?? '',
  city: p?.city ?? '',
  registrationNo: p?.registrationNo ?? '',
  websiteUrl: p?.websiteUrl ?? '',
});

/** The API's error codes this page explains; anything else falls back to a generic line. */
const KNOWN_ERRORS = [
  'FILE_TYPE',
  'DOCUMENTS_LIMIT',
  'PROFESSIONAL_NOT_PENDING',
  'PROFESSIONAL_APPROVED',
  'PRIVATE_STORAGE_OFF',
];
function errorText(t: (key: string) => string, error: unknown): string | null {
  if (!error) return null;
  if (isApiError(error)) {
    if (KNOWN_ERRORS.includes(error.code)) return t(`professional.errors.${error.code}`);
    if (error.statusCode === 413) return t('professional.errors.FILE_TOO_LARGE');
    if (error.statusCode === 400) return t('professional.errors.VALIDATION');
  }
  return t('professional.errors.generic');
}

/**
 * PRO-V1-1: the optional verified professional profile. Independent of the plan: Pro opens tools, only an admin-approved
 * profile gives the badge (and, later, the professional inquiry label). Customers (END_USER) only.
 */
export function ProfessionalPage() {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const profile = useOwnProfessional();
  const withdraw = useWithdrawProfessional();
  const upload = useUploadProfessionalDocument();
  const remove = useRemoveProfessionalDocument();
  const picker = useRef<HTMLInputElement>(null);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  const data = profile.data;

  if (!principal)
    return <Navigate to="/login" replace state={{ returnTo: '/profile/professional' }} />;
  if (principal.role !== 'END_USER') return <Navigate to="/profile" replace />;

  const editable = !data || data.editable;

  return (
    <div className="mx-auto max-w-[520px] space-y-4 md:pt-10">
      <Link
        to="/profile"
        className="inline-flex items-center gap-1 text-sm text-ink-700 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('nav.profile')}
      </Link>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('professional.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('professional.intro')}</p>
      </div>

      {profile.isPending && (
        <p className="text-sm text-ink-500" role="status">
          {t('common.loading')}
        </p>
      )}
      {profile.isError && <Alert tone="danger">{t('professional.errors.generic')}</Alert>}

      {profile.isSuccess && (
        <>
          <StatusPanel profile={data ?? null} />

          {editable && (
            <ProfessionalForm
              key={`${data?.status ?? 'NONE'}-${data?.submittedAt ?? ''}`}
              profile={data ?? null}
            />
          )}

          {data && (
            <section
              className="space-y-3 rounded-[20px] bg-white p-5 ring-1 ring-ink-200"
              aria-labelledby="pro-docs"
            >
              <div>
                <h2 id="pro-docs" className="text-base font-semibold text-ink-950">
                  {t('professional.documents.title')}
                </h2>
                <p className="text-sm text-ink-700">
                  {t(
                    data.documentsEditable
                      ? 'professional.documents.hint'
                      : 'professional.documents.deleted',
                  )}
                </p>
              </div>
              {data.documentsEditable && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={upload.isPending}
                    disabled={data.documents.length >= data.maxDocuments}
                    onClick={() => picker.current?.click()}
                  >
                    {t('professional.documents.choose')}
                  </Button>
                  <input
                    ref={picker}
                    type="file"
                    hidden
                    data-testid="pro-doc-input"
                    accept="application/pdf,image/jpeg,image/png"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) upload.mutate(file);
                      event.target.value = '';
                    }}
                  />
                  <p className="text-xs text-ink-500">
                    {t('professional.documents.limits', { max: data.maxDocuments })}
                  </p>
                </div>
              )}
              {upload.error ? (
                <p className="text-xs text-danger-600">{errorText(t, upload.error)}</p>
              ) : null}
              {data.documents.length > 0 && (
                <ul className="space-y-1.5">
                  {data.documents.map((doc) => (
                    <li
                      key={doc.id}
                      className="flex items-center gap-3 rounded-lg border border-ink-200 px-3 py-2 text-sm"
                    >
                      <FileText className="size-4 shrink-0 text-ink-500" aria-hidden />
                      <button
                        type="button"
                        onClick={() => openLater(fetchProfessionalDocumentLink(doc.id))}
                        className="min-w-0 flex-1 truncate text-left font-medium text-emerald-600 hover:underline"
                      >
                        {doc.name}
                      </button>
                      <span className="flex shrink-0 items-center gap-3 text-xs text-ink-500">
                        {kb(doc.size)}
                        {data.documentsEditable && (
                          <button
                            type="button"
                            className="font-semibold text-danger-600 hover:underline"
                            onClick={() => remove.mutate(doc.id)}
                            aria-label={t('professional.documents.removeDoc', { name: doc.name })}
                          >
                            {t('professional.documents.remove')}
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {data && (
            <section className="space-y-2 rounded-[20px] bg-white p-5 ring-1 ring-ink-200">
              <p className="text-sm text-ink-700">{t('professional.withdrawHint')}</p>
              {confirmWithdraw ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    loading={withdraw.isPending}
                    onClick={() =>
                      withdraw.mutate(undefined, { onSuccess: () => setConfirmWithdraw(false) })
                    }
                  >
                    {t('professional.withdrawConfirm')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setConfirmWithdraw(false)}>
                    {t('common.cancel')}
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => setConfirmWithdraw(true)}>
                  {t('professional.withdraw')}
                </Button>
              )}
              {withdraw.error ? (
                <p className="text-xs text-danger-600">{errorText(t, withdraw.error)}</p>
              ) : null}
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** Seeded from the stored profile; re-mounted (by key) when the stored profile changes, so no effect copies props into state. */
function ProfessionalForm({ profile }: { profile: OwnProfessionalProfile | null }) {
  const { t } = useTranslation();
  const submit = useSubmitProfessional();
  const [draft, setDraft] = useState<Draft>(() => draftOf(profile));
  const [saved, setSaved] = useState(false);
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => {
    setSaved(false);
    setDraft((d) => ({ ...d, [key]: e.target.value }));
  };
  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.title) return;
    submit.mutate(
      {
        title: draft.title,
        officeName: draft.officeName,
        city: draft.city,
        registrationNo: draft.registrationNo,
        websiteUrl: draft.websiteUrl,
      },
      { onSuccess: () => setSaved(true) },
    );
  };
  return (
    <form
      onSubmit={onSubmit}
      className="space-y-4 rounded-[20px] bg-white p-5 ring-1 ring-ink-200"
      noValidate
    >
      <div className="space-y-1.5">
        <label htmlFor="pro-title" className="block text-sm font-medium text-ink-700">
          {t('professional.fields.title')}
        </label>
        <select
          id="pro-title"
          required
          value={draft.title}
          onChange={set('title')}
          className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
        >
          <option value="" disabled>
            {t('professional.fields.titlePlaceholder')}
          </option>
          {PROFESSIONAL_TITLES.map((title) => (
            <option key={title} value={title}>
              {t(`professional.titles.${title}`)}
            </option>
          ))}
        </select>
        <p className="text-xs text-ink-500">{t('professional.fields.titleHint')}</p>
      </div>
      <Field
        label={t('professional.fields.officeName')}
        value={draft.officeName}
        onChange={set('officeName')}
        maxLength={120}
      />
      <Field
        label={t('professional.fields.city')}
        value={draft.city}
        onChange={set('city')}
        maxLength={80}
      />
      <Field
        label={t('professional.fields.registrationNo')}
        hint={t('professional.fields.registrationNoHint')}
        value={draft.registrationNo}
        onChange={set('registrationNo')}
        maxLength={40}
      />
      <Field
        label={t('professional.fields.websiteUrl')}
        type="url"
        inputMode="url"
        placeholder="https://"
        value={draft.websiteUrl}
        onChange={set('websiteUrl')}
        maxLength={300}
      />
      <p className="text-xs text-ink-500">{t('professional.privacy')}</p>
      {submit.error ? (
        <p className="text-xs text-danger-600">{errorText(t, submit.error)}</p>
      ) : null}
      {saved && !submit.error && (
        <p className="text-xs text-emerald-700" role="status">
          {t('professional.saved')}
        </p>
      )}
      <Button type="submit" block loading={submit.isPending} disabled={!draft.title}>
        {profile ? t('professional.resubmit') : t('professional.submit')}
      </Button>
    </form>
  );
}

function StatusPanel({ profile }: { profile: OwnProfessionalProfile | null }) {
  const { t } = useTranslation();
  if (!profile) return <Alert tone="info">{t('professional.status.NONE')}</Alert>;
  switch (profile.status) {
    case 'APPROVED':
      return (
        <Alert tone="success">
          <span className="flex flex-wrap items-center gap-2">
            <VerifiedProfessionalBadge />
            {t('professional.status.APPROVED')}
          </span>
        </Alert>
      );
    case 'PENDING':
      return <Alert tone="info">{t('professional.status.PENDING')}</Alert>;
    default:
      return (
        <Alert tone="warning">
          {t(`professional.status.${profile.status}`)}
          {profile.decisionReason && (
            <span className="mt-1 block">
              {t('professional.reason')}: {profile.decisionReason}
            </span>
          )}
        </Alert>
      );
  }
}
