import { type CanActivate, ForbiddenException, Injectable } from '@nestjs/common';
import { type IncomingHttpHeaders } from 'node:http';
import { AppConfigService } from '../config/app-config.service';

/**
 * OC-19 (owner 2026-12-14): the iPhone Object Capture scan is off for the live launch (`OBJECT_CAPTURE_SCAN_ENABLED`, default
 * false). The vendor's 3D options are the photo model, a ready model file, version reuse, "Model talebi" and surface products.
 *
 * The body is a developer message: no app shows it. The live app (built before OC-19) maps any 403 to its own existing
 * sentence (`objectCapture.flow.uploadErrors.forbidden`); this code is in neither app's vendor-status set, so it neither signs
 * the vendor out nor reloads the vendor's status.
 */
export const OBJECT_CAPTURE_SCAN_OFF = {
  code: 'OBJECT_CAPTURE_SCAN_OFF',
  message: 'Phone scanning is turned off. Upload a ready model file or make the model from photos in the vendor panel.',
} as const;

export function objectCaptureScanOff(): ForbiddenException {
  return new ForbiddenException(OBJECT_CAPTURE_SCAN_OFF);
}

/** The live app's scan upload (`objectCapture/upload.ts` on main): this fixed file name and type, nothing else in the form. */
const LIVE_SCAN_FILE_NAME = 'model.usdz';
const LIVE_SCAN_FILE_TYPE = 'model/vnd.usdz+zip';

/**
 * Whether an `assets/upload` request is a phone scan, as opposed to a ready model file from the web panel (which stays open):
 *  - a `captureFacts` field: only the scan sends it (the web panel's upload form has the file alone), or
 *  - the live app's scan: the fixed `model.usdz` / `model/vnd.usdz+zip` part from a native client, that is with no `Origin`
 *    and a User-Agent that is not a browser's (every browser, the app's WebView included, starts it with `Mozilla/`; the
 *    app's native networking sends `<app>/<build> CFNetwork/… Darwin/…`).
 * A browser upload is never a scan by this rule, whatever the file is called.
 */
export function isPhoneScanUpload(input: {
  captureFacts: unknown;
  file: { originalname?: string; mimetype?: string };
  headers?: IncomingHttpHeaders;
}): boolean {
  if (input.captureFacts !== undefined && input.captureFacts !== null && input.captureFacts !== '') return true;
  if (input.file.originalname !== LIVE_SCAN_FILE_NAME || input.file.mimetype !== LIVE_SCAN_FILE_TYPE) return false;
  const userAgent = input.headers?.['user-agent'] ?? '';
  return !input.headers?.origin && !/^Mozilla\//.test(userAgent);
}

/**
 * The scan-only write routes (`POST capture-evidence`, `POST capture-precheck`, `POST capture-leave-check`): 403 while the scan
 * is off. A guard runs after authentication and before the multipart interceptors, so nothing of the body is read.
 */
@Injectable()
export class ObjectCaptureScanGuard implements CanActivate {
  constructor(private readonly config: AppConfigService) {}

  canActivate(): boolean {
    if (!this.config.objectCaptureScanEnabled) throw objectCaptureScanOff();
    return true;
  }
}
