import {
  Bell,
  CreditCard,
  Heart,
  LifeBuoy,
  LogOut,
  MessageSquare,
  Settings,
  Sofa,
  User,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useLogout, useMe } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';
import { cn } from '../lib/cn';

/** Delay before a hover-opened menu closes once the pointer leaves it, so crossing the gap does not close it. */
const CLOSE_DELAY_MS = 180;

/**
 * Desktop header account entry (Trendyol "Hesabım"): hovering the profile icon (or "Giriş yap" for a guest) slides a
 * menu down under it. Signed in: name and e-mail, the account pages and "Çıkış yap"; guest: sign in / create account.
 * Keyboard focus opens it too, Escape closes it; a click on the icon still goes to the profile (or login) page.
 */
export function ProfileMenu({ pillClassName }: { pillClassName: string }) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const location = useLocation();
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);

  const show = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hideSoon = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  // A new page closes the menu.
  const [seenPath, setSeenPath] = useState(location.pathname);
  if (seenPath !== location.pathname) {
    setSeenPath(location.pathname);
    setOpen(false);
  }

  const name = me.data?.name ?? principal?.email ?? '';
  const items = [
    { to: '/rooms', label: t('nav.rooms'), Icon: Sofa },
    { to: '/favorites', label: t('nav.favorites'), Icon: Heart },
    { to: '/messages', label: t('nav.messages'), Icon: MessageSquare },
    { to: '/notifications', label: t('profile.notifications'), Icon: Bell },
    { to: '/plans', label: t('profile.planShort'), Icon: CreditCard },
    { to: '/settings', label: t('profile.settings'), Icon: Settings },
    { to: '/support', label: t('profile.help'), Icon: LifeBuoy },
  ];
  const item =
    'flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-ink-800 transition-colors hover:bg-ink-100 hover:text-ink-950';

  return (
    <div
      ref={root}
      className="relative"
      data-profile-menu
      onPointerEnter={(e) => e.pointerType === 'mouse' && show()}
      onPointerLeave={(e) => e.pointerType === 'mouse' && hideSoon()}
      onFocus={show}
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        setOpen(false);
        root.current?.querySelector<HTMLElement>('a, button')?.focus();
      }}
    >
      {principal ? (
        <NavLink
          to="/profile"
          aria-label={t('nav.profile')}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={menuId}
          className={({ isActive }) =>
            cn(pillClassName, 'w-10 justify-center px-0', (isActive || open) && 'bg-ink-100')
          }
        >
          <User className="size-[18px]" aria-hidden />
        </NavLink>
      ) : (
        <NavLink
          to="/login"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={menuId}
          className="flex h-10 shrink-0 items-center whitespace-nowrap rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-600"
        >
          {t('auth.signIn')}
        </NavLink>
      )}

      {/* Always rendered so it can slide; hidden from pointer, keyboard and screen readers while closed. */}
      <div
        id={menuId}
        role="menu"
        aria-label={principal ? t('nav.profile') : t('auth.signIn')}
        inert={!open}
        aria-hidden={!open}
        className={cn(
          // pt-2 bridges the gap under the icon, so moving down into the menu never leaves it.
          'absolute right-0 top-full z-30 w-64 pt-2 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none',
          open ? 'visible translate-y-0 opacity-100' : 'invisible -translate-y-2 opacity-0',
        )}
      >
        <div className="rounded-2xl border border-ink-200 bg-ink-50 p-2 shadow-[0_10px_28px_rgba(26,23,20,0.18)]">
          {principal ? (
            <>
              <Link
                to="/profile"
                role="menuitem"
                className="mb-1 flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-ink-100"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-sm font-semibold text-white">
                  {name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-ink-950">{name}</span>
                  <span className="block truncate text-xs text-ink-500">{principal.email}</span>
                </span>
              </Link>
              <div className="my-1 border-t border-ink-200" />
              {items.map(({ to, label, Icon }) => (
                <Link key={to} to={to} role="menuitem" className={item}>
                  <Icon className="size-4 text-ink-500" aria-hidden />
                  {label}
                </Link>
              ))}
              <div className="my-1 border-t border-ink-200" />
              <button
                type="button"
                role="menuitem"
                disabled={logout.isPending}
                onClick={() =>
                  logout.mutateAsync().finally(() => {
                    setOpen(false);
                    void navigate('/');
                  })
                }
                className={cn(item, 'text-danger-600 hover:text-danger-600')}
              >
                <LogOut className="size-4" aria-hidden />
                {t('auth.signOut')}
              </button>
            </>
          ) : (
            <div className="space-y-2 p-2">
              <Link
                to="/login"
                role="menuitem"
                className="flex h-10 w-full items-center justify-center rounded-lg bg-emerald-500 text-sm font-semibold text-white hover:bg-emerald-600"
              >
                {t('auth.signIn')}
              </Link>
              <Link
                to="/register"
                role="menuitem"
                className="flex h-10 w-full items-center justify-center rounded-lg border border-ink-200 bg-ink-50 text-sm font-semibold text-ink-950 hover:bg-ink-100"
              >
                {t('auth.register')}
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
