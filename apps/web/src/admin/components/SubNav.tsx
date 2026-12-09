import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { cn } from '../../lib/cn';
import { useAdminMe } from '../access.api';
import { type AdminNavItem, navTarget } from '../nav';

/** Second-level links inside a section (e.g. Moderasyon: Raporlar · Cevap ön onayı · İşlem geçmişi). */
export function SubNav({ items, label }: { items: AdminNavItem[]; label: string }) {
  const { t } = useTranslation();
  const me = useAdminMe();
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {items
        .filter((item) => (!item.requiresCommerce || me.data?.commerceAvailable) && navTarget(item, me.data?.areas) !== null)
        .map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              cn(
                'whitespace-nowrap rounded-full px-3 py-[7px] text-xs font-semibold transition-colors',
                isActive ? 'bg-ink-950 text-white' : 'bg-white text-ink-700 hover:bg-ink-100',
              )
            }
          >
            {t(item.key)}
          </NavLink>
        ))}
    </nav>
  );
}
