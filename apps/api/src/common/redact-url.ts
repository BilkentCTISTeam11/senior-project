export function redactUrl(url: string): string {
  if (/^\/api\/v1\/commerce\/iyzico\/(?:callback|webhook)\/?\?/i.test(url)) return url.split('?')[0]!;
  return url
    .replace(/(\/(?:public\/+shares|public\/+project-shares|copy-invites|vendor-invites|admin-invites)\/+)[^/?#]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:refresh)?token(?:\[[^\]=&#]*\])?=)[^&#]*/gi, '$1[REDACTED]');
}

/**
 * The page a request came from (`Referer`). On our own site the browser sends its whole address, and the links for a new password, an
 * invitation or a shared design carry their secret there: the query is dropped, and so is what follows /share/ and /invite/.
 */
export function redactPage(referer: string): string {
  if (!URL.canParse(referer)) return '[REDACTED]';
  const { origin, pathname } = new URL(referer);
  return origin + pathname.replace(/(\/(?:share|invite)\/).+/i, '$1[REDACTED]');
}
