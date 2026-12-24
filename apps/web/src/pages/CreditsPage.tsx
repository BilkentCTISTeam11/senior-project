import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  CREDIT_SOURCES,
  CREDITS_PAGE_SIZE,
  isHttpUrl,
  useCatalogCredits,
  type CreditSource,
} from '../catalog/credits.api';
import { ChangeNote, CreditLink } from '../components/catalog/CreditLines';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Chip } from '../components/ui/Chip';
import { PageHeader } from '../components/ui/PageHeader';

/**
 * CV2-05g — global, read-only licences and credits page. Public (guests included): a CC-BY credit has to be
 * reachable by anyone who sees the work. No editing controls exist.
 */
export function CreditsPage() {
  const { t } = useTranslation();
  const [source, setSource] = useState<CreditSource | undefined>(undefined);
  const [page, setPage] = useState(1);
  const credits = useCatalogCredits({ source, page });
  const data = credits.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / CREDITS_PAGE_SIZE)) : 1;

  return (
    <section className="mx-auto max-w-3xl space-y-5" data-testid="credits-page">
      <PageHeader title={t('credits.title')} back="/profile" />
      <p className="text-sm text-ink-700">{t('credits.intro')}</p>

      {credits.isPending && (
        <p role="status" className="text-ink-500">
          {t('common.loading')}
        </p>
      )}
      {credits.isError && (
        <div role="alert" className="space-y-2">
          <p className="text-danger-600">{t('credits.error')}</p>
          <Button size="sm" variant="secondary" onClick={() => void credits.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      {data && (
        <>
          <div className="space-y-2">
            <h2 className="text-[13px] font-semibold text-emerald-600">{t('credits.summary')}</h2>
            {data.groups.map((group) => (
              <Card
                key={`${group.source}|${group.licenceId}|${group.licenceUrl}`}
                className="space-y-1 p-3 text-sm"
              >
                <p className="font-medium">{t(`credits.sources.${group.source}`)}</p>
                <p className="text-ink-700">
                  {group.attribution} ·{' '}
                  <CreditLink href={group.licenceUrl}>{group.licenceName}</CreditLink>
                </p>
                {group.source === 'abo' && (
                  <p className="text-xs text-ink-500">{t('credits.aboBuilders')}</p>
                )}
                <p className="text-xs text-ink-500">
                  {t('credits.products', { count: group.productCount })}
                </p>
              </Card>
            ))}
          </div>

          {(data.textureGroups?.length ?? 0) > 0 && (
            <div className="space-y-2" data-testid="credits-texture-groups">
              <h2 className="text-[13px] font-semibold text-emerald-600">
                {t('credits.texturesTitle')}
              </h2>
              {data.textureGroups!.map((group) => (
                <Card key={`${group.source}|${group.licenceId}`} className="space-y-1 p-3 text-sm">
                  <p className="font-medium">{t(`credits.textureSources.${group.source}`)}</p>
                  <p className="text-ink-700">
                    {group.attribution} ·{' '}
                    <CreditLink href={group.licenceUrl}>{group.licenceName}</CreditLink>
                  </p>
                  <p className="text-xs text-ink-500">
                    {t('credits.products', { count: group.productCount })}
                  </p>
                </Card>
              ))}
            </div>
          )}

          <div className="space-y-3">
            <h2 className="text-[13px] font-semibold text-emerald-600">{t('credits.listTitle')}</h2>
            <div className="flex flex-wrap gap-2">
              <Chip
                active={source === undefined}
                onClick={() => {
                  setSource(undefined);
                  setPage(1);
                }}
              >
                {t('credits.filterAll')}
              </Chip>
              {CREDIT_SOURCES.map((s) => (
                <Chip
                  key={s}
                  active={source === s}
                  onClick={() => {
                    setSource(s);
                    setPage(1);
                  }}
                >
                  {t(`credits.sources.${s}`)}
                </Chip>
              ))}
            </div>
            {data.items.length === 0 ? (
              <p className="text-sm text-ink-500">{t('credits.empty')}</p>
            ) : (
              <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200 bg-ink-50">
                {data.items.map((item, index) => (
                  <li key={`${index}|${item.productSlug}`} className="space-y-1 p-3 text-sm">
                    <Link to={`/p/${item.productSlug}`} className="font-medium hover:underline">
                      {item.productName}
                    </Link>
                    <p className="text-ink-700">
                      {item.author} ·{' '}
                      <CreditLink href={item.licenceUrl} context={item.productName}>
                        {item.licenceName}
                      </CreditLink>{' '}
                      · <ChangeNote changes={item.changes} />
                      {isHttpUrl(item.sourceUrl) && (
                        <>
                          {' · '}
                          <CreditLink href={item.sourceUrl} context={item.productName}>
                            {t('credits.source')}
                          </CreditLink>
                        </>
                      )}
                    </p>
                    {item.generator && (
                      <p className="text-xs text-ink-500">
                        {t('credits.generatedWith', { name: item.generator.name })}
                        {isHttpUrl(item.generator.termsUrl) && (
                          <>
                            {' · '}
                            <CreditLink href={item.generator.termsUrl} context={item.productName}>
                              {t('credits.generatorTerms')}
                            </CreditLink>
                          </>
                        )}
                      </p>
                    )}
                    {item.photo && (
                      <p className="text-xs text-ink-500">
                        {t('credits.sourcePhoto')}: {item.photo.author} ·{' '}
                        <CreditLink href={item.photo.licenceUrl} context={item.productName}>
                          {item.photo.licenceName}
                        </CreditLink>
                        {isHttpUrl(item.photo.sourceUrl) && (
                          <>
                            {' · '}
                            <CreditLink href={item.photo.sourceUrl} context={item.productName}>
                              {t('credits.source')}
                            </CreditLink>
                          </>
                        )}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {pages > 1 && (
              <div className="flex items-center justify-between gap-3">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  {t('common.previous')}
                </Button>
                <span aria-live="polite" className="text-xs text-ink-500">
                  {t('credits.pageOf', { page, pages })}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  {t('common.nextItem')}
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
