/**
 * Vendor portal navigation (Figma "Header — Vendor · Fixed" + "Vendor Module Navigation").
 * Module tabs are switched on (`ready`) as their phase ships, so the bar never links to a missing screen.
 */
export interface PortalNavItem {
  to: string;
  key: string;
  end?: boolean;
  ready: boolean;
}

export const primaryNav: PortalNavItem[] = [
  { to: '/vendor', key: 'vendorPortal.nav.overview', end: true, ready: true },
  { to: '/vendor/products', key: 'vendorPortal.nav.products', ready: true },
  { to: '/vendor/inbox', key: 'vendorPortal.nav.inbox', ready: true },
];

export const moduleNav: PortalNavItem[] = [
  { to: '/vendor/inquiries', key: 'vendorPortal.module.inquiries', ready: false },
  { to: '/vendor/stock', key: 'vendorPortal.module.stock', ready: false },
  { to: '/vendor/reviews', key: 'vendorPortal.module.reviews', ready: false },
  { to: '/vendor/analytics', key: 'vendorPortal.module.analytics', ready: false },
  { to: '/vendor/campaigns', key: 'vendorPortal.module.campaigns', ready: false },
  { to: '/vendor/store', key: 'vendorPortal.module.store', ready: false },
  { to: '/vendor/settings', key: 'vendorPortal.module.settings', ready: false },
];
