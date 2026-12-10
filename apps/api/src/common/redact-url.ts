export function redactUrl(url: string): string {
  if (/^\/api\/v1\/commerce\/iyzico\/(?:callback|webhook)\/?\?/i.test(url)) return url.split('?')[0]!;
  return url.replace(/(\/(?:public\/shares|copy-invites)\/)[^/?#]+/g, '$1[REDACTED]');
}
