import { type ComponentProps, useEffect } from 'react';
import { Link, Navigate, type NavigateFunction } from 'react-router';
import type { Role } from '../auth/auth.store';
import { type Surface, surfaceUrl } from './surface';

/**
 * Links and redirects that may cross to another host (subdomains-partner-admin.md 2.4, phase P5). `surfaceUrl` returns the
 * path unchanged while the split is off (and on `all`/`app`), so everything here is then a plain in-app link, as today.
 */

type HostSurface = Exclude<Surface, 'all'>;

/** `surfaceUrl` gave an absolute URL: the target is another host. */
export function isOtherHost(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url);
}

/** Go to `url`: a full page load for another host (history cannot change origin), the router otherwise. */
export function leave(url: string, navigate: NavigateFunction, options?: { replace?: boolean }): void {
  if (!isOtherHost(url)) {
    void navigate(url, options);
    return;
  }
  if (options?.replace) window.location.replace(url);
  else window.location.assign(url);
}

/** `<Navigate replace>` to a page of `surface`, which may be on another host. */
export function NavigateToSurface({ surface, to }: { surface: HostSurface; to: string }) {
  const url = surfaceUrl(surface, to);
  const external = isOtherHost(url);
  useEffect(() => {
    if (external) window.location.replace(url);
  }, [external, url]);
  return external ? null : <Navigate to={url} replace />;
}

type LinkProps = ComponentProps<typeof Link>;

/** `<Link>` to a page of `surface`: a plain same-tab `<a>` when that page lives on another host. */
export function SurfaceLink({ surface, to, ...rest }: { surface: HostSurface; to: string } & Omit<LinkProps, 'to'>) {
  const url = surfaceUrl(surface, to);
  if (!isOtherHost(url)) return <Link to={url} {...rest} />;
  // Router-only props mean nothing to another host.
  const { state: _state, replace: _replace, preventScrollReset: _scroll, relative: _relative, viewTransition: _vt, discover: _discover, prefetch: _prefetch, reloadDocument: _reload, ...anchor } = rest;
  return <a href={url} {...anchor} />;
}

/** Roles that may hold a session on each surface (table 2.1). The API enforces this (P3a); the client only explains it. */
const ROLES_BY_SURFACE: Record<Surface, readonly Role[]> = {
  consumer: ['END_USER'],
  partner: ['VENDOR_USER'],
  admin: ['ADMIN'],
  app: ['END_USER', 'VENDOR_USER', 'ADMIN'],
  all: ['END_USER', 'VENDOR_USER', 'ADMIN'],
};

export function roleAllowedOn(surface: Surface, role: string): boolean {
  return (ROLES_BY_SURFACE[surface] as readonly string[]).includes(role);
}
