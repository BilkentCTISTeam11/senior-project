import { Store } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { type ResolvedModule } from '../../catalog/home.api';
import { cn } from '../../lib/cn';
import { ProductGrid } from './ProductCard';

/**
 * A13 → Discover (decision ?D): the curated sections in the order the team set. A section whose content went
 * offline (vendor no longer approved, product taken down) arrives empty from the server and is skipped here.
 * The admin preview (A13 "Önizleme") renders the same component, so what the team sees is what customers get.
 */
export function HomeModules({ modules, preview = false }: { modules: ResolvedModule[]; preview?: boolean }) {
  return (
    // The preview is a picture of the page: nothing in it can be clicked or reached with the keyboard.
    <div className={cn('space-y-8', preview && 'pointer-events-none select-none')} inert={preview}>
      {modules.map((m) => (
        <HomeModuleView key={m.id} module={m} preview={preview} />
      ))}
    </div>
  );
}

function HomeModuleView({ module: m, preview }: { module: ResolvedModule; preview: boolean }) {
  const { t } = useTranslation();
  const c = m.content;
  const heading = (
    <div className="mb-3 space-y-0.5">
      <h2 className="text-lg font-semibold text-ink-950">{m.title}</h2>
      {m.subtitle && <p className="text-sm text-ink-500">{m.subtitle}</p>}
    </div>
  );
  switch (c.kind) {
    case 'hero':
      return (
        <section aria-label={m.title} className="flex flex-col gap-4 rounded-2xl bg-copper-100 px-6 py-8 md:flex-row md:items-center md:py-12">
          <div className="min-w-0 flex-1">
            <p className="text-2xl font-bold text-ink-950">{m.title}</p>
            {m.subtitle && <p className="mt-1 text-sm text-ink-700">{m.subtitle}</p>}
          </div>
          {c.linkUrl && (
            <Link
              to={c.linkUrl}
              tabIndex={preview ? -1 : undefined}
              className="flex h-10 shrink-0 items-center self-start rounded-lg bg-ink-950 px-4 text-sm font-semibold text-white hover:bg-ink-900 md:self-auto"
            >
              {c.linkLabel || t('discover.home.explore')}
            </Link>
          )}
        </section>
      );
    case 'vendors':
      if (c.vendors.length === 0) return null;
      return (
        <section aria-label={m.title}>
          {heading}
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {c.vendors.map((v) => (
              <li key={v.id}>
                <Link to={`/v/${v.slug}`} tabIndex={preview ? -1 : undefined} className="flex items-center gap-3 rounded-xl border border-ink-200 bg-white p-3 hover:bg-ink-50">
                  {v.logoUrl ? (
                    <img src={v.logoUrl} alt="" className="size-10 rounded-lg object-cover" />
                  ) : (
                    <span className="flex size-10 items-center justify-center rounded-lg bg-ink-100">
                      <Store className="size-5 text-ink-500" aria-hidden />
                    </span>
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-ink-950">{v.companyName}</span>
                    {v.city && <span className="block truncate text-xs text-ink-500">{v.city}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      );
    case 'products':
      if (c.products.length === 0) return null;
      return (
        <section aria-label={m.title} className={cn(preview && 'pointer-events-none')}>
          {heading}
          <ProductGrid products={c.products} />
        </section>
      );
    case 'rooms':
      return (
        <section aria-label={m.title}>
          {heading}
          <ul className="flex flex-wrap gap-2">
            {c.rooms.map((r) => (
              <li key={r.label}>
                <Link
                  to={`/search?q=${encodeURIComponent(r.query)}`}
                  tabIndex={preview ? -1 : undefined}
                  className="inline-flex h-10 items-center rounded-full border border-ink-200 bg-white px-4 text-sm font-medium text-ink-950 hover:bg-ink-100"
                >
                  {r.label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      );
  }
}
