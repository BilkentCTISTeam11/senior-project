import {
  BarChart3,
  Boxes,
  Inbox,
  LayoutDashboard,
  type LucideIcon,
  Megaphone,
  MessagesSquare,
  Package,
  ReceiptText,
  Settings,
  Star,
  Store,
} from 'lucide-react';

/**
 * Vendor portal navigation (Figma "Header — Vendor · Fixed" + "Vendor Module Navigation").
 * Both lists are shown together in the bottom menu bar of the vendor shell.
 * Module tabs are switched on (`ready`) as their phase ships, so the bar never links to a missing screen.
 */
export interface PortalNavItem {
  to: string;
  key: string;
  end?: boolean;
  ready: boolean;
  Icon: LucideIcon;
}

export const primaryNav: PortalNavItem[] = [
  { to: '/vendor', key: 'vendorPortal.nav.overview', end: true, ready: true, Icon: LayoutDashboard },
  { to: '/vendor/products', key: 'vendorPortal.nav.products', ready: true, Icon: Package },
  { to: '/vendor/inbox', key: 'vendorPortal.nav.inbox', ready: true, Icon: Inbox },
];

export const commerceOrdersNav: PortalNavItem = {
  to: '/vendor/orders', key: 'commerce.orders', ready: true, Icon: ReceiptText,
};

export const moduleNav: PortalNavItem[] = [
  { to: '/vendor/inquiries', key: 'vendorPortal.module.inquiries', ready: true, Icon: MessagesSquare },
  { to: '/vendor/stock', key: 'vendorPortal.module.stock', ready: true, Icon: Boxes },
  { to: '/vendor/reviews', key: 'vendorPortal.module.reviews', ready: true, Icon: Star },
  { to: '/vendor/analytics', key: 'vendorPortal.module.analytics', ready: true, Icon: BarChart3 },
  { to: '/vendor/campaigns', key: 'vendorPortal.module.campaigns', ready: true, Icon: Megaphone },
  { to: '/vendor/store', key: 'vendorPortal.module.store', ready: true, Icon: Store },
  { to: '/vendor/settings', key: 'vendorPortal.module.settings', ready: true, Icon: Settings },
];
