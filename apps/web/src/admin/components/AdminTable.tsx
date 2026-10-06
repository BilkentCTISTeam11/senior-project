import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { openRowLink, rowLinkClass } from '../../lib/rowLink';
import { type useAdminList } from '../api';
import { adminButton } from '../styles';
import { ErrorState } from './StateViews';

export interface Column<T> {
  key: string;
  header: ReactNode;
  /** Tailwind width class, e.g. `w-[250px]`; the last column takes the rest. */
  className?: string;
  render: (row: T) => ReactNode;
}

type AdminList<T> = ReturnType<typeof useAdminList<T>>;

/**
 * Figma admin list card: title, "N kayıt", ink-100 header row, 68 px rows with hairlines and "Daha fazla göster".
 * Loading, error (incl. 403) and empty states are part of the table so every screen gets them.
 */
export function AdminTable<T>({
  title,
  list,
  columns,
  rowKey,
  empty,
  actions,
}: {
  title: string;
  list: AdminList<T>;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  empty: ReactNode;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const { query, items, total } = list;

  return (
    <section className="rounded-[14px] border border-ink-200 bg-white p-5" aria-label={title}>
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-[17px] font-semibold text-ink-950">{title}</h2>
          {query.isSuccess && <p className="text-[13px] text-ink-500">{t('admin.table.records', { count: total })}</p>}
        </div>
        {actions}
      </div>

      {query.isPending ? (
        <div className="space-y-2" role="status" aria-label={t('common.loading')}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[68px] animate-pulse rounded-lg bg-ink-100/60" />
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        empty
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] border-separate border-spacing-0 text-left text-[13px]">
            <thead>
              <tr className="text-[11px] font-semibold uppercase text-ink-500">
                {columns.map((c, i) => (
                  <th
                    key={c.key}
                    scope="col"
                    className={cn(
                      'h-[42px] bg-ink-100 px-3 font-semibold',
                      i === 0 && 'rounded-l-lg',
                      i === columns.length - 1 && 'rounded-r-lg',
                      c.className,
                    )}
                  >
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr
                  key={rowKey(row)}
                  onClick={openRowLink}
                  onAuxClick={openRowLink}
                  className={cn('[&:not(:last-child)>td]:border-b [&>td]:border-ink-200', rowLinkClass)}
                >
                  {columns.map((c) => (
                    <td key={c.key} className={cn('h-[68px] px-3 align-middle text-ink-700', c.className)}>
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {query.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button
            variant="secondary"
            className={adminButton.secondary}
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t('admin.table.loadMore', { shown: items.length, total })}
          </Button>
        </div>
      )}
    </section>
  );
}
