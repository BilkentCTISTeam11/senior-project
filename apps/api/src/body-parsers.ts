import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { DESIGN_BODY_LIMIT } from '@keyif/scene-schema';

/**
 * The express module @nestjs/platform-express itself runs on (the API does not depend on express directly), so the
 * parsers below are exactly the ones Nest would have registered.
 */
const express = createRequire(createRequire(__filename).resolve('@nestjs/platform-express'))('express') as {
  json: (options: { limit: number | string }) => RequestHandler;
  raw: (options: { type: string; limit: number | string; inflate?: boolean }) => RequestHandler;
  urlencoded: (options: { extended: boolean; limit: number | string }) => RequestHandler;
};

/** Exactly `PUT /api/v1/designs/:id` and `POST /api/v1/designs/:id/check`: the design save body (CV3-01a Part F). */
const DESIGN_ROUTE = /^\/api\/v1\/designs\/[0-9a-fA-F-]{36}(\/check)?$/;
/** Exactly `PUT /api/v1/capture/rooms/:roomId/object-crops/:objectRef/:index`: one object crop as a raw JPEG (M9-1b3). */
const CROP_ROUTE = /^\/api\/v1\/capture\/rooms\/[0-9a-fA-F-]{36}\/object-crops\/[0-9a-fA-F-]{36}\/\d{1,2}$/;
/** M9-1c2: `.../object-crops/:objectRef/gen/:index`, a generation photo (raw JPEG up to 1 MB). */
const GEN_CROP_ROUTE = /^\/api\/v1\/capture\/rooms\/[0-9a-fA-F-]{36}\/object-crops\/[0-9a-fA-F-]{36}\/gen\/\d{1,2}$/;
export const CROP_BODY_LIMIT = 204_800;
export const GEN_CROP_BODY_LIMIT = 1_048_576;

export function isCropBodyRoute(method: string, path: string): boolean {
  return method === 'PUT' && (CROP_ROUTE.test(path) || GEN_CROP_ROUTE.test(path));
}

export const DEFAULT_BODY_LIMIT = 100 * 1024;

/**
 * How long one request may take to arrive as a whole. No route needs more: the largest bodies are the files of a presentation (136 MB,
 * with the same limit of their own) and a vendor's 3D file (60 MB). The same as Node's default, so that an update of Node does not change it.
 */
export const REQUEST_TIMEOUT_MS = 300_000;

/** Exactly `POST /api/v1/webhooks/resend`: read as raw bytes for the signature check (mail bounce tracking). */
export const WEBHOOK_BODY_LIMIT = 256 * 1024;
export const isWebhookBodyRoute = (method: string, path: string): boolean => method === 'POST' && path === '/api/v1/webhooks/resend';
export const PROPOSE_BODY_LIMIT = 16 * 1024 * 1024;
const PROPOSE_ROUTE = /^\/api\/v1\/designs\/[0-9a-fA-F-]{36}\/ai\/propose$/;
const IYZICO_RETURN_ROUTE = /^\/api\/v1\/commerce\/iyzico\/callback\/?$/i;
const IYZICO_WEBHOOK_ROUTE = /^\/api\/v1\/commerce\/iyzico\/webhook\/?$/i;

/** Only the photo-bearing proposal request gets the 16 MB JSON allowance. */
export function isProposeBodyRoute(method: string, path: string): boolean {
  return method === 'POST' && PROPOSE_ROUTE.test(path);
}

export const CHAT_IMAGE_BODY_LIMIT = 6 * 1024 * 1024;
const CHAT_IMAGE_ROUTE = /^\/api\/v1\/chat\/conversations\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\/messages$/;
export const isChatImageBodyRoute = (method: string, path: string): boolean => method === 'POST' && CHAT_IMAGE_ROUTE.test(path);
/** The large chat parser runs before auth, so it only serves requests that at least present a bearer token. */
export const isChatImageBodyRequest = (method: string, path: string, authorization: string | undefined): boolean =>
  isChatImageBodyRoute(method, path) && /^Bearer\s+\S/i.test(authorization ?? '');

export function isDesignBodyRoute(method: string, path: string): boolean {
  const match = DESIGN_ROUTE.exec(path);
  return match !== null && (match[1] ? method === 'POST' : method === 'PUT');
}

/** Deepest JSON nesting a request body may have (objects and arrays; the top level is depth 1). */
export const MAX_BODY_DEPTH = 64;

/**
 * True when `value` nests objects/arrays deeper than `max`. Iterative, so a hostile body cannot overflow the stack here
 * (the global validation pipe and serialisers recurse and would answer 500 on a few thousand levels).
 */
export function jsonDepthExceeds(value: unknown, max = MAX_BODY_DEPTH): boolean {
  if (Buffer.isBuffer(value)) return false; // a raw body (object crop) has no nesting
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (node === null || typeof node !== 'object') continue;
    if (depth > max) return true;
    for (const child of Array.isArray(node) ? node : Object.values(node as Record<string, unknown>)) {
      if (child !== null && typeof child === 'object') stack.push([child, depth + 1]);
    }
  }
  return false;
}

/**
 * Body parsing for the whole API, used by `main.ts` and the e2e app. Create the app with `bodyParser: false`: JSON is
 * capped at 100 kB, except the two design routes at `DESIGN_BODY_LIMIT` (192 kB) and authenticated chat-message
 * routes at 6 MiB for one request-only photo, but only when the request carries a bearer token (the parser runs before
 * auth, so a request without one keeps the 100 kB default). Anonymous chat remains 100 kB. Body-parser skips a body that
 * an earlier parser already read. The photo-bearing propose POST alone allows 16 MB. A body over its limit is a JSON 413 `PAYLOAD_TOO_LARGE` (these parsers run before
 * Nest's exception filter). The scoped parser is wrapped, so its handler is never named `jsonParser`, the name Nest
 * looks for when deciding whether to add its own global parser. A JSON body nested deeper than 64 levels is a JSON 400
 * `PAYLOAD_TOO_DEEP`.
 */
export function configureBodyParsers(app: INestApplication, commerceEnabled = false): void {
  // Mail bounce tracking: the Resend webhook keeps its exact bytes (the Svix signature covers them), any content type, 256 kB.
  const webhookRaw = express.raw({ type: '*/*', limit: WEBHOOK_BODY_LIMIT });
  app.use(function webhookBodyParser(req: Request, res: Response, next: NextFunction) {
    if (isWebhookBodyRoute(req.method, req.path)) webhookRaw(req, res, next);
    else next();
  });
  const proposeJson = express.json({ limit: PROPOSE_BODY_LIMIT });
  app.use(function proposeBodyParser(req: Request, res: Response, next: NextFunction) {
    if (isProposeBodyRoute(req.method, req.path)) proposeJson(req, res, next);
    else next();
  });
  // M9-1b3: the crop route only. A declared Content-Length over 200 KB is refused before any body byte is read; the raw
  // parser's own limit covers a chunked body. Other content types on this route leave `req.body` unset (the handler answers 400).
  const cropRaw = express.raw({ type: 'image/jpeg', limit: CROP_BODY_LIMIT });
  const genCropRaw = express.raw({ type: 'image/jpeg', limit: GEN_CROP_BODY_LIMIT });
  app.use(function cropBodyParser(req: Request, res: Response, next: NextFunction) {
    if (!isCropBodyRoute(req.method, req.path)) return next();
    // Parsing runs before the auth guard: no bearer token, no buffering (the guard still validates the token itself).
    if (!/^Bearer\s+\S+/i.test(req.headers.authorization ?? '')) {
      res.status(401).json({ statusCode: 401, code: 'UNAUTHORIZED', message: 'Authentication is required.' });
      return;
    }
    const declared = Number(req.headers['content-length']);
    const tooLarge = () => res.status(413).json({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' });
    const isGen = GEN_CROP_ROUTE.test(req.path);
    if (Number.isFinite(declared) && declared > (isGen ? GEN_CROP_BODY_LIMIT : CROP_BODY_LIMIT)) {
      tooLarge();
      return;
    }
    (isGen ? genCropRaw : cropRaw)(req, res, (err?: unknown) => {
      if ((err as { type?: string } | undefined)?.type === 'entity.too.large') {
        tooLarge();
        return;
      }
      next(err);
    });
  });
  const designJson = express.json({ limit: DESIGN_BODY_LIMIT });
  app.use(function designBodyParser(req: Request, res: Response, next: NextFunction) {
    if (isDesignBodyRoute(req.method, req.path)) designJson(req, res, next);
    else next();
  });
  const chatImageJson = express.json({ limit: CHAT_IMAGE_BODY_LIMIT });
  app.use(function chatImageBodyParser(req: Request, res: Response, next: NextFunction) {
    if (isChatImageBodyRequest(req.method, req.path, req.headers.authorization)) chatImageJson(req, res, next);
    else next();
  });
  const iyzicoWebhookRaw = express.raw({ type: 'application/json', limit: 16 * 1024, inflate: false });
  if (commerceEnabled) app.use(function iyzicoWebhookBodyParser(req: Request, res: Response, next: NextFunction) {
    if (req.method !== 'POST' || !IYZICO_WEBHOOK_ROUTE.test(req.path)) return next();
    const unsupported = () => res.status(415).json({ statusCode: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Expected uncompressed JSON.' });
    if (!req.is('application/json')) {
      unsupported();
      return;
    }
    iyzicoWebhookRaw(req, res, (err?: unknown) => {
      const type = (err as { type?: string } | undefined)?.type;
      if (!err || type === 'entity.too.large') return next(err);
      if (type === 'encoding.unsupported') {
        unsupported();
        return;
      }
      // Body parser errors can carry raw payment notification bytes.
      res.status(400).json({ statusCode: 400, code: 'COMMERCE_WEBHOOK_BODY_INVALID', message: 'Invalid payment notification.' });
    });
  });
  const iyzicoReturnForm = express.urlencoded({ extended: false, limit: 16 * 1024 });
  if (commerceEnabled) app.use(function iyzicoReturnBodyParser(req: Request, res: Response, next: NextFunction) {
    if (req.method !== 'POST' || !IYZICO_RETURN_ROUTE.test(req.path)) return next();
    if (!req.is('application/x-www-form-urlencoded')) {
      res.status(415).json({ statusCode: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Expected a checkout return form.' });
      return;
    }
    iyzicoReturnForm(req, res, (err?: unknown) => {
      if (!err || (err as { type?: string }).type === 'entity.too.large') return next(err);
      // Parser errors can contain the raw provider token.
      res.status(400).json({ statusCode: 400, code: 'INVALID_FORM', message: 'The checkout return form is invalid.' });
    });
  });
  app.use(express.json({ limit: DEFAULT_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: true, limit: DEFAULT_BODY_LIMIT }));
  app.use(function bodyTooLarge(err: { type?: string } | undefined, _req: Request, res: Response, next: NextFunction) {
    if (err?.type !== 'entity.too.large') return next(err);
    res.status(413).json({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' });
  });
  app.use(function invalidJson(err: { type?: string } | undefined, _req: Request, res: Response, next: NextFunction) {
    if (err?.type !== 'entity.parse.failed') return next(err);
    // body-parser's SyntaxError carries the entire raw body. Never pass photo bytes to exception loggers.
    res.status(400).json({ statusCode: 400, code: 'INVALID_JSON', message: 'The request body is not valid JSON.' });
  });
  // CV3-01b-1 review: a body nested deeper than MAX_BODY_DEPTH is a 400 before any pipe or handler sees it (never 500).
  app.use(function bodyTooDeep(req: Request, res: Response, next: NextFunction) {
    if (!jsonDepthExceeds(req.body)) return next();
    res.status(400).json({ statusCode: 400, code: 'PAYLOAD_TOO_DEEP', message: `The request body is nested more than ${MAX_BODY_DEPTH} levels deep.` });
  });
}
