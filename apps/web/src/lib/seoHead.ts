/**
 * SEO-02: the server-rendered /p/:slug and /v/:slug pages carry head tags for the landing URL only (`data-seo`: description,
 * canonical, Open Graph, JSON-LD) and its title. The SPA does not manage them, so on the first navigation to another path they
 * are removed and the title goes back to the shell's, unless a page set its own meanwhile.
 */
export function dropServerHeadOnNavigate(
  subscribe: (listener: (state: { location: { pathname: string } }) => void) => () => void,
  doc: Document = document,
  shellTitle = 'Renoda',
): void {
  if (!doc.head.querySelector('[data-seo]')) return;
  const landing = doc.location.pathname;
  const serverTitle = doc.title;
  const unsubscribe = subscribe((state) => {
    if (state.location.pathname === landing) return;
    doc.head.querySelectorAll('[data-seo]').forEach((n) => n.remove());
    if (doc.title === serverTitle) doc.title = shellTitle;
    unsubscribe();
  });
}
