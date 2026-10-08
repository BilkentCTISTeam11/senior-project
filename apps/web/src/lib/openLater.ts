/**
 * Opens a link that is fetched after a click (a short-lived document URL) in a new tab. The tab is opened during the
 * click, while the browser still allows it, and pointed at the link once it arrives; popup blockers stop tabs that
 * are opened only after the request. If the request fails the empty tab is closed again.
 */
export function openLater(link: Promise<{ url: string }>): void {
  const tab = window.open('', '_blank');
  if (tab) tab.opener = null;
  link.then(
    ({ url }) => {
      if (tab) tab.location.href = url;
      else window.open(url, '_blank', 'noopener');
    },
    () => tab?.close(),
  );
}
