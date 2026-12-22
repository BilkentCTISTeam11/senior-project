import type { RouteObject } from 'react-router';
import { AuthLayout } from '../layouts/AuthLayout';
import { AdminInvitePage } from '../pages/auth/AdminInvitePage';
import {
  ForgotPasswordPage,
  ForgotPasswordSentPage,
  ResetPasswordPage,
} from '../pages/auth/ForgotPasswordPages';
import { LoginPage } from '../pages/auth/LoginPage';
import { RegisterChoicePage } from '../pages/auth/RegisterChoicePage';
import { RegisterUserPage } from '../pages/auth/RegisterUserPage';
import { RegisterVendorPage } from '../pages/auth/RegisterVendorPage';
import { VendorInvitePage } from '../pages/auth/VendorInvitePage';
import { VendorSubmittedPage } from '../pages/auth/VendorSubmittedPage';
import { VerifyEmailPage } from '../pages/auth/VerifyEmailPage';
import type { Surface } from '../surface/surface';

type AuthPage =
  | 'login'
  | 'register'
  | 'register/user'
  | 'register/vendor'
  | 'register/vendor/submitted'
  | 'verify-email'
  | 'forgot-password'
  | 'forgot-password/sent'
  | 'reset-password'
  | 'vendor-invite'
  | 'admin-invite';

/** Every auth page, in the order the single router listed them. */
const AUTH_PAGES: readonly RouteObject[] = [
  { path: 'login', Component: LoginPage },
  { path: 'register', Component: RegisterChoicePage },
  { path: 'register/user', Component: RegisterUserPage },
  { path: 'register/vendor', Component: RegisterVendorPage, handle: { wide: true } },
  { path: 'register/vendor/submitted', Component: VendorSubmittedPage },
  { path: 'verify-email', Component: VerifyEmailPage },
  { path: 'forgot-password', Component: ForgotPasswordPage },
  { path: 'forgot-password/sent', Component: ForgotPasswordSentPage },
  { path: 'reset-password', Component: ResetPasswordPage },
  { path: 'vendor-invite', Component: VendorInvitePage },
  { path: 'admin-invite', Component: AdminInvitePage },
];

const PASSWORD_PAGES: readonly AuthPage[] = ['forgot-password', 'forgot-password/sent', 'reset-password'];

/**
 * Which auth pages each surface serves (subdomains-partner-admin.md 2.2). The per-surface copy (vendor wording on
 * partner, no register link on admin) and the partner `/register` alias come with P5 and P6; this only selects pages.
 */
const AUTH_PAGES_BY_SURFACE: Record<Surface, readonly AuthPage[] | 'every'> = {
  all: 'every',
  // The phone's host: as today, except the admin invite, which is only ever accepted on the admin host (2.2, 2.3).
  app: AUTH_PAGES.map((route) => route.path as AuthPage).filter((page) => page !== 'admin-invite'),
  consumer: ['login', 'register', 'register/user', 'verify-email', ...PASSWORD_PAGES],
  partner: ['login', 'register/vendor', 'register/vendor/submitted', 'verify-email', ...PASSWORD_PAGES, 'vendor-invite'],
  admin: ['login', ...PASSWORD_PAGES, 'admin-invite'],
};

export function authRoutes(surface: Surface): RouteObject {
  const allowed = AUTH_PAGES_BY_SURFACE[surface];
  const children = allowed === 'every' ? [...AUTH_PAGES] : AUTH_PAGES.filter((route) => allowed.includes(route.path as AuthPage));
  return { Component: AuthLayout, children };
}
