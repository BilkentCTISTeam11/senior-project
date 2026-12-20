import {
  getCurrentLegalDocument,
  getLegalDocument,
  listLegalVersions,
  type LegalDocumentType,
} from '@keyif/legal';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Markdown } from '../../lib/markdown';

const FALLBACK_LOCALE = 'tr';

/** `effectiveAt` is an ISO date (or date-time); show it in the reader's language, in UTC so the day never shifts. */
function formatDate(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' }).format(date);
}

/**
 * KVKK privacy notice (M9-3 §6.1). Public: no auth and no app shell, so the phone can open it without signing in.
 * `/privacy` shows the current version, `/privacy/v/:version` an older one. `?locale=` picks the language when a text
 * exists in it; otherwise the Turkish text is shown.
 */
export function PrivacyPage({
  type = 'PRIVACY',
  basePath = '/privacy',
}: { type?: LegalDocumentType; basePath?: string } = {}) {
  const { t, i18n } = useTranslation();
  const { version } = useParams();
  const [search] = useSearchParams();

  const wanted = (search.get('locale') ?? i18n.language ?? FALLBACK_LOCALE)
    .slice(0, 2)
    .toLowerCase();
  const locale = listLegalVersions(type, wanted).length > 0 ? wanted : FALLBACK_LOCALE;
  const versions = listLegalVersions(type, locale);
  const localeQuery = search.get('locale')
    ? `?locale=${encodeURIComponent(search.get('locale') ?? '')}`
    : '';

  const doc =
    version === undefined
      ? getCurrentLegalDocument(type, locale)
      : /^\d+$/.test(version)
        ? getLegalDocument(type, Number(version), locale)
        : null;

  return (
    <div className="min-h-full bg-ink-50 px-4 py-6 md:py-10">
      <main className="mx-auto max-w-[720px]">
        {doc ? (
          <>
            <div lang={doc.locale}>
              <Markdown
                source={doc.markdown}
                afterTitle={
                  <>
                    {doc.draft && (
                      <Alert tone="warning" className="mt-3">
                        {t('legal.privacy.draftBanner')}
                      </Alert>
                    )}
                    {wanted !== locale && (
                      <Alert className="mt-3">{t('legal.privacy.onlyTurkish')}</Alert>
                    )}
                    <p className="my-3 text-sm text-ink-500">
                      {t('legal.privacy.version', { version: doc.version })}
                      {' · '}
                      {doc.effectiveAt
                        ? t('legal.privacy.effective', {
                            date: formatDate(doc.effectiveAt, i18n.language),
                          })
                        : t('legal.privacy.effectivePending')}
                    </p>
                  </>
                }
              />
            </div>
            {versions.length > 1 && (
              <nav
                className="mt-10 border-t border-ink-200 pt-4 text-sm"
                aria-label={t('legal.privacy.versions')}
              >
                <p className="font-semibold">{t('legal.privacy.versions')}</p>
                <ul className="mt-2 space-y-1">
                  {versions.map((v) => (
                    <li key={v.version}>
                      <Link
                        to={`${basePath}/v/${v.version}${localeQuery}`}
                        className="text-accent-600 underline"
                        aria-current={v.version === doc.version ? 'page' : undefined}
                      >
                        {t('legal.privacy.version', { version: v.version })}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            )}
          </>
        ) : (
          <div className="py-12 text-center">
            <h1 className="text-xl font-semibold tracking-tight">
              {t('legal.privacy.notFoundTitle')}
            </h1>
            <p className="mt-2 text-ink-500">{t('legal.privacy.notFoundBody')}</p>
            <Link
              to={`${basePath}${localeQuery}`}
              className="mt-4 inline-block text-accent-600 underline"
            >
              {t('legal.privacy.currentLink')}
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}
