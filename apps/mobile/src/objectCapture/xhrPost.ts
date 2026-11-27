/**
 * OC-12 device test 2 (2026-11-26, docs/tasks/capture/OC-12-flow-v2-phone.md "Device test 2"): the guided capture's
 * multipart POSTs (the AI calls, the skeleton and the submit) go through XMLHttpRequest + FormData with React Native's
 * `{uri, name, type}` file parts, as the model and evidence uploads (upload.ts, evidenceUpload.ts) that work on the device.
 * The app's global `fetch` is Expo's `expo/fetch` (expo/src/winter/runtime.native.ts installs it), whose FormData
 * conversion (expo/src/winter/fetch/convertFormData.ts) throws on a `{uri}` part: on the phone every such call failed at
 * once as NETWORK and never reached the server.
 */

/** A text field, or a local file by its uri (React Native's FormData part). */
export type XhrPart = string | { uri: string; name: string; type: string };
export type XhrReply = { status: number; text: string };
export type XhrFailure = 'NETWORK' | 'TIMEOUT' | 'ABORTED';

export class XhrPostError extends Error {
  constructor(readonly code: XhrFailure, readonly detail: string) {
    super(code);
  }
}

/** The longest reason a diagnostics line keeps (the host refuses longer ones too). */
export const MAX_DETAIL_LENGTH = 120;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/**
 * A failure's reason for the diagnostics line: one line of at most MAX_DETAIL_LENGTH characters, a URL replaced by
 * `<url>` (no path, no query), a bearer token by `<token>`, control and bidi characters dropped. Empty when nothing is left.
 * Flow v3 review (finding 10): a bare host name without a scheme ("connect to api.renoda.app"), an IPv4 address and
 * `localhost` (each with a port or a path) become `<host>`.
 */
/** A host name (labels joined by dots, a letter top-level label), an IPv4 address or localhost, with an optional port and path. */
const HOST = /\b(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}|\d{1,3}(?:\.\d{1,3}){3}|localhost)(?::\d{1,5})?(?:\/\S*)?/giu;

export function diagnosticsDetail(text: unknown): string {
  if (typeof text !== 'string') return '';
  const clean = text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/giu, '<url>')
    .replace(/bearer\s+\S+/giu, 'Bearer <token>')
    .replace(HOST, '<host>')
    .replace(CONTROL, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return clean.length > MAX_DETAIL_LENGTH ? `${clean.slice(0, MAX_DETAIL_LENGTH - 1)}…` : clean;
}

/**
 * One POST: `Authorization: Bearer <token>`, the parts in order (text fields before files: the server reads them in
 * order) and no Content-Type by hand (React Native supplies the multipart boundary). Resolves with any HTTP answer
 * (status and text); rejects `XhrPostError` NETWORK (with the native error text as the detail), TIMEOUT (our deadline,
 * which then aborts the request) or ABORTED (cancelled from elsewhere).
 */
export function xhrPost(url: string, token: string, parts: readonly (readonly [string, XhrPart])[], timeoutMs: number,
  create: () => XMLHttpRequest = () => new XMLHttpRequest()): Promise<XhrReply> {
  return new Promise((resolve, reject) => {
    const request = create();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (outcome: XhrReply | XhrPostError) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      request.onload = null; request.onerror = null; request.ontimeout = null; request.onabort = null;
      if (outcome instanceof XhrPostError) reject(outcome); else resolve(outcome);
    };
    try {
      request.open('POST', url);
      request.timeout = timeoutMs;
      request.withCredentials = false;
      request.setRequestHeader('Authorization', `Bearer ${token}`);
      const body = new FormData();
      for (const [name, part] of parts) body.append(name, part as unknown as Blob);
      request.onload = () => {
        // Status 0 is no answer at all (the request never reached a server).
        if (request.status === 0) finish(new XhrPostError('NETWORK', diagnosticsDetail(request.responseText) || 'status 0'));
        else finish({ status: request.status, text: typeof request.responseText === 'string' ? request.responseText : '' });
      };
      // React Native puts the native error's text in responseText on an error.
      request.onerror = () => finish(new XhrPostError('NETWORK', diagnosticsDetail(request.responseText) || 'xhr error'));
      request.ontimeout = () => finish(new XhrPostError('TIMEOUT', `deadline ${timeoutMs} ms`));
      request.onabort = () => finish(new XhrPostError('ABORTED', 'aborted'));
      // Our own deadline covers the whole request, the answer's body included; it settles first, then aborts.
      timer = setTimeout(() => {
        finish(new XhrPostError('TIMEOUT', `deadline ${timeoutMs} ms`));
        try { request.abort(); } catch { /* already done */ }
      }, timeoutMs);
      request.send(body);
    } catch (error) {
      finish(new XhrPostError('NETWORK', diagnosticsDetail(error instanceof Error ? `${error.name}: ${error.message}` : String(error)) || 'send failed'));
    }
  });
}

/** The server's `code` in a JSON error body, when it is one (an upper-case word); null otherwise. Never the body itself. */
export function serverCode(text: string, pattern: RegExp = /^[A-Z][A-Z0-9_]{0,31}$/): string | null {
  try {
    const json: unknown = JSON.parse(text);
    const code = json && typeof json === 'object' && 'code' in json ? (json as { code: unknown }).code : null;
    return typeof code === 'string' && pattern.test(code) ? code : null;
  } catch {
    return null;
  }
}

/**
 * A failure's HTTP status (when there was an answer) and its short reason for the diagnostics line: the error's own
 * `detail`, else its message when that is not just its code; nothing for an empty one.
 */
export function failureFacts(error: unknown): { status?: number; detail?: string } {
  if (typeof error !== 'object' || error === null) return {};
  const value = error as { status?: unknown; detail?: unknown; code?: unknown; message?: unknown };
  const facts: { status?: number; detail?: string } = {};
  if (typeof value.status === 'number' && Number.isInteger(value.status) && value.status > 0) facts.status = value.status;
  const raw = typeof value.detail === 'string' && value.detail !== '' ? value.detail
    : typeof value.message === 'string' && value.message !== value.code ? value.message : '';
  const detail = diagnosticsDetail(raw);
  if (detail) facts.detail = detail;
  return facts;
}
