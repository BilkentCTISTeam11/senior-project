import { type ReactNode } from 'react';
import type { Role } from '../auth/auth.store';
import { RequireRole } from '../auth/RequireAuth';
import { EmbedPanel } from '../embed/EmbedPanel';
import { isEmbedded } from '../embed/host';
import { NotFoundPage } from '../pages/NotFoundPage';

export interface PanelOptions {
  /**
   * The `app` surface (the phone's host) serves the panels only inside the app's WebView; a plain browser there gets
   * the not-found page (subdomains-partner-admin.md 2.4). Presentation only: the API decides who may do what.
   */
  embeddedOnly?: boolean;
}

/** The wrapper every panel had before the split: embed bridge, then the role check, then the layout. */
export function PanelShell({
  prefix,
  roles,
  embeddedOnly,
  children,
}: PanelOptions & { prefix: '/vendor' | '/admin'; roles: Role[]; children: ReactNode }) {
  if (embeddedOnly && !isEmbedded()) return <NotFoundPage />;
  return (
    <EmbedPanel prefix={prefix}>
      <RequireRole roles={roles}>{children}</RequireRole>
    </EmbedPanel>
  );
}
