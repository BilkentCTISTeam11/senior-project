import type { HostToWeb } from '../editor/protocol';

/** What a screen can do with a panel WebView it embeds (P3-6g): post a host message to the page. */
export interface PanelHandle {
  sendToPage: (message: HostToWeb) => void;
}
