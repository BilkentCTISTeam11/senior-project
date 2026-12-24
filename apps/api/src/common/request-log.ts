import { redactPage, redactUrl } from './redact-url';

interface LoggedRequest {
  url: string;
  headers?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * What the request log never holds: cookies in either direction (the answer to a sign-in carries the refresh token), the authorization
 * header, bodies, and the secrets that links carry in their address: of the request itself and of the page it came from.
 */
export const requestLogRules = {
  redact: [
    'req.headers.authorization',
    'req.headers.cookie',
    // Cloudflare Access: the same token as its cookie, and the visitor's address.
    'req.headers["cf-access-jwt-assertion"]',
    'req.headers["cf-access-authenticated-user-email"]',
    'req.headers["x-iyz-signature-v3"]',
    'req.headers["svix-signature"]',
    'req.body',
    'req.raw.body',
    'res.headers["set-cookie"]',
  ],
  serializers: {
    req: (req: LoggedRequest) => {
      const url = redactUrl(req.url);
      const referer = req.headers?.referer;
      return {
        ...req,
        url,
        ...(url !== req.url ? { params: undefined, query: undefined } : {}),
        ...(typeof referer === 'string' ? { headers: { ...req.headers, referer: redactPage(referer) } } : {}),
      };
    },
  },
};
