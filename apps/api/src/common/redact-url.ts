export function redactUrl(url: string): string {
  return url.replace(/(\/(?:public\/shares|copy-invites)\/)[^/?#]+/g, '$1[REDACTED]');
}
