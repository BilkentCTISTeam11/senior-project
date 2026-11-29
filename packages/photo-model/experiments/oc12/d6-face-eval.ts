/**
 * OC-12 D6 (§22.5 W2.0, owner decision 3 of 2026-11-28): the face from the front edge, measured before it ships. One guide
 * call per view still of one capture with the W2.1 prompt (`view`, `frontEdge`; code works out the face), compared with the
 * ground truth of device test 4 and with the answers that test recorded. One command:
 *
 *   ANTHROPIC_API_KEY=… OC12_LEDGER=<abs path of the test stack's ledger.json> \
 *     pnpm --filter @keyif/photo-model exec tsx experiments/oc12/d6-face-eval.ts \
 *     --capture <abs dir> [--diagnostics <abs jsonl>] [--out <abs dir>] [--from-still N] (--dry-run | --own-captures)
 *
 *   (`--dry-run` needs neither variable.)
 *
 * - **Crops** are rebuilt from the capture folder (`NNN.jpg`, `NNN.mask`, `manifest.json`) exactly as the phone makes them
 *   (`apps/mobile/modules/capabilities/ios/ProductCaptureAiImage.swift`): the mask's box (nonzero bytes; the mask covers the
 *   whole image) plus 10 % on every side, kept in the image; turned upright by `productCaptureUprightTurns` from the still's
 *   camera transform; 768 px on the long side, never enlarged; JPEG 85. The phone ignores EXIF orientation (CIImage), so
 *   this does too. A still without a mask, or with an empty one, is never sent (CLO row (c)). Then the route's own re-encode
 *   (`ProductCaptureAiService.checkImage`: upright, no metadata, JPEG 90). Pixel resampling differs (CoreImage vs sharp's
 *   lanczos), the geometry does not.
 * - **Before** (0 USD): the manifest's recorded `face`/`faceConfidence` per still; with `--diagnostics`, the device test's
 *   `ai` lines too (the call kind, its angle, cost and time), matched to a still through the `label` line that follows.
 * - **After**: one `guide` call per still, built as the phone's `requestGuide` (kind, locale "tr", coverage, parts; no hints,
 *   no size, no product name: the diagnostics never log it) through `parseCaptureAiRequest` and `captureAiPrompt`, sent as
 *   the route sends it (`captureAiMessageBody`: claude-haiku-5-5, 300 tokens, thinking off, effort low) with the SDK the
 *   API uses (`@anthropic-ai/sdk` from `apps/api`, no new dependency), 8 s, no retries, an explicit base URL.
 *   `sidesSeen` is the distinct recorded labels of the earlier view stills (what the phone counted), `partsSeen` the parts
 *   the diagnostics recorded for them, `parts` the recognise answer's (default leg, seat, back).
 * - **Money**: the key is read from ANTHROPIC_API_KEY only, never printed or written; without it (or without
 *   `--own-captures`, CLO) the command refuses before any file is touched. The ledger is the test stack's ONE ledger, from
 *   OC12_LEDGER only (§22.6: absolute, ending in `/ledger.json`, already there; else refused before any file is touched),
 *   and its path is printed in the budget line. A capture with more than `D6_MAX_CALLS` (8) view stills is refused; the
 *   run's calls × the bound per call must fit `D6_RUN_CAP_USD` (0.005) and, with the ledger, D6's cap (0.01 USD) and the
 *   12 USD total, all before the first call. The run holds the ledger lock; each call reserves its bound in the ledger
 *   (`budget.ts`, experiment D6) before it and settles the actual cost (usage at `apps/api/src/ai/ai-pricing.ts`) after it.
 *   **No retries**: the SDK client and each call have `maxRetries: 0`, and each still is sent once. A failed call keeps its
 *   bound and stops the run; `--from-still N` (N = the failed still's index) resumes there without repeating the calls
 *   before it: their answers are carried over from `report.json` in `--out` (same capture, a paid run). `--dry-run` sends
 *   nothing, needs no key and no ledger, writes no ledger, and prints the request sizes.
 * - **Output** under `--out` (default `<repo>/oc12-experiments-out/D6`, git-ignored): `crops/NNN.jpg` (exactly the bytes a
 *   paid run sends; the owner's photos, never committed), `report.json` and `report.md`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { aiCostMicroUsd } from '../../../../apps/api/src/ai/ai-pricing';
import { CAPTURE_SIDES, parseCaptureManifest, type CaptureFace, type CaptureManifest, type CaptureSide } from '../../src/fit/capture.js';
import {
  CAPTURE_AI_MODEL,
  captureAiMessageBody,
  captureAiPrompt,
  parseCaptureAiRequest,
  readCaptureAiAnswer,
  type CaptureAiFrontEdge,
  type CaptureAiMessageBody,
  type CaptureAiViewName,
  type CaptureGuidance,
} from '../../src/fit/capture-ai.js';
import { FIT_PART_ROLES, type FitPartRole } from '../../src/fit/templates.js';
import { BudgetError, checkReserve, readLedger, requireLedgerFile, reserve, settle, withLedgerLock } from './budget.js';

const REPO = resolve(import.meta.dirname, '../../../..');
export const D6_DEFAULT_OUT = join(REPO, 'oc12-experiments-out', 'D6');
/** The route's client: `CAPTURE_AI_TIMEOUT_MS`, and the API's default host (`AI_BASE_URL` empty). */
export const D6_TIMEOUT_MS = 8_000;
export const D6_BASE_URL = 'https://api.anthropic.com';
/**
 * The route's bound for a one-still call (`captureAiBoundUsd(1)`: 1600 image tokens in, 2000 text tokens at the cache-write
 * rate (§22.8: the system block is cached, a write costs 1.25× input), 300 out).
 */
export const D6_BOUND_TOKENS = { input: 1_600, cacheWrite: 2_000, output: 300 } as const;
const usdOfUsage = (usage: D6Usage) => Number(aiCostMicroUsd(CAPTURE_AI_MODEL, usage)) / 1_000_000;
export const D6_BOUND_USD = usdOfUsage({ inputTokens: D6_BOUND_TOKENS.input, outputTokens: D6_BOUND_TOKENS.output, cacheReadTokens: 0, cacheWriteTokens: D6_BOUND_TOKENS.cacheWrite });
/** §22.6 (Router expert): at most 8 calls a run (one per view still), and the run's bound at most 0.005 USD. */
export const D6_MAX_CALLS = 8;
export const D6_RUN_CAP_USD = 0.005;
export const D6_AI_EDGE = 768;
export const D6_MASK_MARGIN = 0.1;
export const D6_PHONE_JPEG_QUALITY = 85;
export const D6_ROUTE_JPEG_QUALITY = 90;

/**
 * §22.5's ground truth for device test 4 (c6854292), by still index 0–7 (the table's stills 1–8). From the photos and the
 * depth-derived turn, never from an AI answer; the face as a person in front of the product facing it names it.
 */
export const D6_TRUTH: Readonly<Record<number, { view: CaptureAiViewName; frontEdge: CaptureAiFrontEdge; face: CaptureFace; note?: string }>> = {
  0: { view: 'front', frontEdge: 'toward', face: 'front' },
  1: { view: 'side', frontEdge: 'right', face: 'left' },
  2: { view: 'side', frontEdge: 'right', face: 'left' },
  3: { view: 'back', frontEdge: 'away', face: 'back', note: 'three-quarter' },
  4: { view: 'side', frontEdge: 'left', face: 'right' },
  5: { view: 'side', frontEdge: 'left', face: 'right', note: 'three-quarter' },
  6: { view: 'side', frontEdge: 'right', face: 'left' },
  7: { view: 'side', frontEdge: 'left', face: 'right' },
};

// MARK: - The phone's crop (ProductCaptureAiImage.swift), ported

export interface PixelRect { x: number; y: number; width: number; height: number }
/** Swift's `.rounded()`: to nearest, halves away from zero. */
const swiftRound = (value: number) => Math.sign(value) * Math.round(Math.abs(value));

/** `productCaptureMaskBounds`: the nonzero bytes' box; null when none is set or the mask's size does not match. */
export function d6MaskBounds(mask: Uint8Array, width: number, height: number): PixelRect | null {
  if (width <= 0 || height <= 0 || mask.length !== width * height) return null;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] !== 0) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** `productCaptureAiCropRect`: the box in image pixels, grown by `margin` of its size on every side, kept in the image. */
export function d6CropRect(box: PixelRect | null, maskWidth: number, maskHeight: number, imageWidth: number, imageHeight: number, margin = D6_MASK_MARGIN): PixelRect | null {
  if (imageWidth <= 0 || imageHeight <= 0 || !box || box.width <= 0 || box.height <= 0 || maskWidth <= 0 || maskHeight <= 0) return null;
  const sx = imageWidth / maskWidth, sy = imageHeight / maskHeight;
  const w = box.width * sx, h = box.height * sy;
  const x0 = Math.max(0, Math.floor(box.x * sx - margin * w)), y0 = Math.max(0, Math.floor(box.y * sy - margin * h));
  const x1 = Math.min(imageWidth, Math.ceil(box.x * sx + w + margin * w)), y1 = Math.min(imageHeight, Math.ceil(box.y * sy + h + margin * h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** `productCaptureUprightTurns`: counter-clockwise quarter turns (0–3) that bring the world's up to the image's top. */
export function d6UprightTurns(transform: readonly number[]): number {
  if (transform.length !== 16 || !transform.every((v) => Number.isFinite(v))) return 0;
  const x = transform[1]!, y = transform[5]!;
  if (Math.hypot(x, y) <= 0.2) return 0;
  const turns = swiftRound((Math.PI / 2 - Math.atan2(y, x)) / (Math.PI / 2));
  return ((turns % 4) + 4) % 4;
}

/** `productCaptureAiOutputSize`: the long side at most `longEdge`, never enlarged. */
export function d6OutputSize(crop: PixelRect, turns: number, longEdge = D6_AI_EDGE): { width: number; height: number } {
  const [w, h] = turns % 2 === 0 ? [crop.width, crop.height] : [crop.height, crop.width];
  if (w <= 0 || h <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, longEdge / Math.max(w, h));
  return { width: Math.max(1, swiftRound(w * scale)), height: Math.max(1, swiftRound(h * scale)) };
}

export interface D6Crop { jpeg: Buffer; width: number; height: number; turns: number; crop: PixelRect; orientation: number | null }

/**
 * A still's crop as the phone makes it, then the route's re-encode; null when the still has no mask box (never the whole
 * frame). Stages: extract → turn → scale, each lossless until the final JPEGs.
 */
export async function d6Crop(jpeg: Buffer, mask: Uint8Array, maskWidth: number, maskHeight: number, transform: readonly number[]): Promise<D6Crop | null> {
  const box = d6MaskBounds(mask, maskWidth, maskHeight);
  if (!box) return null;
  const meta = await sharp(jpeg).metadata();
  if (!meta.width || !meta.height) return null;
  const crop = d6CropRect(box, maskWidth, maskHeight, meta.width, meta.height);
  if (!crop) return null;
  const turns = d6UprightTurns(transform);
  const size = d6OutputSize(crop, turns);
  // No argument-less rotate() on the source: the phone's CIImage(data:) ignores EXIF orientation.
  const extracted = await sharp(jpeg).extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height }).png().toBuffer();
  // CoreImage turns counter-clockwise; sharp's rotate is clockwise.
  const turned = turns === 0 ? extracted : await sharp(extracted).rotate(((4 - turns) % 4) * 90).png().toBuffer();
  const phone = await sharp(turned).resize(size.width, size.height, { fit: 'fill' }).jpeg({ quality: D6_PHONE_JPEG_QUALITY }).toBuffer();
  // The route (`checkImage`): upright by EXIF (none here), no metadata, JPEG 90.
  const sent = await sharp(phone).rotate().jpeg({ quality: D6_ROUTE_JPEG_QUALITY }).toBuffer();
  return { jpeg: sent, width: size.width, height: size.height, turns, crop, orientation: meta.orientation ?? null };
}

// MARK: - Before: the recorded answers

export interface D6Before {
  face: CaptureFace | null;
  faceConfidence: number | null;
  /** The device test's AI line for this still (with --diagnostics). A recognise call covered stills 0 and 1 together. */
  call: { kind: 'recognise' | 'guide'; face: string | null; faceYaw: number | null; usd: number | null; ms: number | null; sharedBy: number } | null;
}

type Line = Record<string, unknown>;
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown) => (typeof value === 'string' ? value : null);

/**
 * The device test's `ai` lines of this capture (from the manifest's `createdAt` to the first `end` after it), each matched
 * to stills through the `label` lines with `labelSource: "ai"` that follow it (an `ai` line carries no frame index).
 * Returns per still: the call and, for the parts, what that call saw.
 */
export function d6RecordedCalls(jsonl: string, createdAt: string): Map<number, { call: NonNullable<D6Before['call']>; parts: FitPartRole[] }> {
  const out = new Map<number, { call: NonNullable<D6Before['call']>; parts: FitPartRole[] }>();
  const start = Date.parse(createdAt);
  let pending: { call: NonNullable<D6Before['call']>; parts: FitPartRole[]; left: number } | null = null;
  for (const raw of jsonl.split('\n')) {
    if (raw.trim() === '') continue;
    let line: Line;
    try { line = JSON.parse(raw) as Line; } catch { continue; }
    const at = Date.parse(str(line.t) ?? '');
    if (!(at >= start)) continue;
    if (line.event === 'end') break;
    if (line.event === 'ai' && line.ok === true && (line.kind === 'recognise' || line.kind === 'guide')) {
      const faces = (str(line.faces) ?? str(line.face) ?? '').split(',').filter(Boolean);
      const parts = (str(line.parts) ?? '').split(',').filter((p): p is FitPartRole => (FIT_PART_ROLES as readonly string[]).includes(p));
      const sharedBy = line.kind === 'recognise' ? Math.max(1, faces.length) : 1;
      pending = { call: { kind: line.kind, face: null, faceYaw: num(line.faceYaw), usd: num(line.usd), ms: num(line.ms), sharedBy }, parts, left: sharedBy };
      continue;
    }
    if (line.event === 'label' && line.labelSource === 'ai' && pending && typeof line.frame === 'number') {
      out.set(line.frame, { call: { ...pending.call, face: str(line.face) }, parts: pending.parts });
      pending.left -= 1;
      if (pending.left <= 0) pending = null;
    }
  }
  return out;
}

// MARK: - The run

export interface D6Usage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface D6Message { content: { type: string; text?: string }[]; stop_reason: string | null; usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } }
/** The one SDK boundary (tests give a fake; nothing in a test reaches the network). */
export interface D6Transport { create(body: CaptureAiMessageBody, options: { signal: AbortSignal; timeout: number }): Promise<D6Message> }

/** The SDK exactly as the route's `sdkCaptureAiTransport` builds it, loaded from `apps/api` (the same package and version). */
export function sdkD6Transport(key: string): D6Transport {
  const require = createRequire(join(REPO, 'apps', 'api', 'package.json'));
  const mod = require('@anthropic-ai/sdk') as { default?: unknown; Anthropic?: unknown };
  const Anthropic = (mod.default ?? mod.Anthropic ?? mod) as new (options: Record<string, unknown>) => {
    messages: { create(body: unknown, options: Record<string, unknown>): Promise<D6Message> };
  };
  const client = new Anthropic({ apiKey: key, baseURL: D6_BASE_URL, timeout: D6_TIMEOUT_MS, maxRetries: 0, logLevel: 'off', openTelemetry: false });
  return { create: (body, options) => client.messages.create(body, { signal: options.signal, timeout: options.timeout, maxRetries: 0 }) };
}

export interface D6After {
  view: CaptureAiViewName | null; frontEdge: CaptureAiFrontEdge | null; faceConfidence: number | null;
  face: CaptureFace | null; faceYawDeg: number | null; next: CaptureGuidance['next'] | null;
  outcome: 'ok' | 'invalid_answer'; stop: string | null; text: string | null;
  tokens: { input: number; output: number }; usd: number; ms: number;
}

export interface D6Still {
  index: number; file: string;
  truth: (typeof D6_TRUTH)[number] | null;
  request: { width: number; height: number; turns: number; crop: PixelRect; orientation: number | null; jpegBytes: number; base64Chars: number; systemChars: number; textChars: number; bodyBytes: number; sidesSeen: CaptureSide[]; partsSeen: FitPartRole[] } | null;
  skipped: string | null;
  before: D6Before;
  after: D6After | null;
  /** §22.6: `after` carried over from the earlier run's report (`--from-still`), not sent in this run. */
  fromEarlierRun: boolean;
}

export interface D6Counts {
  stills: number; sideViews: number;
  before: { face: number; faceSide: number };
  after: { calls: number; face: number; faceSide: number; view: number; frontEdgeSide: number; invalid: number } | null;
  usd: number; meanMs: number | null;
}

export interface D6Report {
  experiment: 'D6'; captureId: string; dryRun: boolean; model: string; boundUsdPerCall: number;
  /** §22.6: the first still sent in this run (`--from-still`, 0 = all); earlier stills' answers are carried over. */
  fromStill: number;
  stills: D6Still[]; counts: D6Counts;
}

export interface D6Options {
  capture: string; diagnostics?: string; out: string; dryRun: boolean; ownCaptures?: boolean;
  /** From ANTHROPIC_API_KEY only; never printed or written. */
  key?: string;
  /** The model's transport for a paid run (default: the SDK with `key`). */
  transport?: (key: string) => D6Transport;
  /** A paid run's ledger: the CLI gives OC12_LEDGER (raw); checked by `requireLedgerFile`. A dry run ignores it. */
  ledger?: string;
  /** §22.6: resume at this view still's index (a whole number naming a view still); 0 or absent = from the start. */
  fromStill?: number;
  log?: (line: string) => void;
}

/** §22.6: refuse a capture with more than `D6_MAX_CALLS` view stills, and a run whose bound passes `D6_RUN_CAP_USD`. */
export function d6CheckRun(viewStills: number, calls: number, boundUsd = D6_BOUND_USD): void {
  if (viewStills > D6_MAX_CALLS) throw new BudgetError(`the capture has ${viewStills} view stills; D6 sends at most ${D6_MAX_CALLS}; nothing was sent`);
  if (calls * boundUsd > D6_RUN_CAP_USD) {
    throw new BudgetError(`${calls} calls × ${boundUsd.toFixed(6)} USD would pass the run cap of ${D6_RUN_CAP_USD} USD; nothing was sent`);
  }
}

interface D6Plan { manifest: CaptureManifest; views: CaptureManifest['frames']; fromStill: number; ledger: string | null }

/** The earlier run's answers for a resumed run: only from a paid report of the same capture. */
function d6EarlierStills(out: string, captureId: string): Map<number, D6Still> {
  const file = join(out, 'report.json');
  if (!existsSync(file)) return new Map();
  let report: Partial<D6Report>;
  try { report = JSON.parse(readFileSync(file, 'utf8')) as Partial<D6Report>; } catch { return new Map(); }
  if (report.experiment !== 'D6' || report.captureId !== captureId || report.dryRun !== false || !Array.isArray(report.stills)) return new Map();
  return new Map(report.stills.filter((s) => s.after).map((s) => [s.index, s]));
}

const sidesOrder = (sides: Iterable<CaptureSide>) => { const set = new Set(sides); return CAPTURE_SIDES.filter((side) => set.has(side)); };

export async function runD6(options: D6Options): Promise<D6Report> {
  // Refused before ANY file is touched (no lock, no ledger, no output folder).
  if (!options.dryRun && !options.ownCaptures) throw new BudgetError('--own-captures is required: only the owner\'s or the team\'s own captures, with no people (CLO); nothing was sent');
  if (!options.dryRun && !options.key) throw new BudgetError('ANTHROPIC_API_KEY is not set; nothing was sent');
  const ledger = options.dryRun ? null : requireLedgerFile(options.ledger);
  const fromStill = options.fromStill ?? 0;
  if (!(Number.isInteger(fromStill) && fromStill >= 0)) throw new BudgetError(`--from-still must be a whole number ≥ 0 (got ${fromStill}); nothing was sent`);
  const manifest: CaptureManifest | null = parseCaptureManifest(readFileSync(join(options.capture, 'manifest.json'), 'utf8'));
  if (!manifest) throw new Error(`${options.capture}/manifest.json is not a valid manifest v2`);
  const views = manifest.frames.filter((frame) => frame.role === 'view');
  if (fromStill > 0 && !views.some((frame) => frame.index === fromStill)) throw new BudgetError(`--from-still ${fromStill} is not a view still of this capture; nothing was sent`);
  d6CheckRun(views.length, views.filter((frame) => frame.index >= fromStill).length);
  const plan: D6Plan = { manifest, views, fromStill, ledger };
  if (!ledger) return runD6Inner(options, plan);
  return withLedgerLock(ledger, () => runD6Inner(options, plan));
}

async function runD6Inner(options: D6Options, plan: D6Plan): Promise<D6Report> {
  const log = options.log ?? ((line: string) => console.info(line));
  const { manifest, views, fromStill } = plan;
  const recorded = options.diagnostics ? d6RecordedCalls(readFileSync(options.diagnostics, 'utf8'), manifest.createdAt) : new Map();
  const parts: FitPartRole[] = [...recorded.values()].find((r) => r.call.kind === 'recognise')?.parts ?? ['leg', 'seat', 'back'];
  const ledgerPath = plan.ledger!;
  const earlierRun = fromStill > 0 && !options.dryRun ? d6EarlierStills(options.out, manifest.captureId) : new Map<number, D6Still>();
  const crops = join(options.out, 'crops');
  mkdirSync(crops, { recursive: true });

  if (!options.dryRun) {
    // The whole run's bound must fit before the first call; each call then reserves its own.
    const calls = views.filter((frame) => frame.index >= fromStill).length;
    log(`${checkReserve(readLedger(ledgerPath), 'D6', calls * D6_BOUND_USD).replace('this call', `this run (${calls} calls)`)} (run cap ${D6_RUN_CAP_USD}); ledger ${ledgerPath}`);
  }
  if (fromStill > 0) {
    const before = views.filter((frame) => frame.index < fromStill).length;
    log(`[D6] resumed at still ${fromStill}: ${[...earlierRun.keys()].filter((index) => index < fromStill).length} of ${before} earlier answers carried over from ${join(options.out, 'report.json')}`);
  }
  const transport = options.dryRun ? null : (options.transport ?? sdkD6Transport)(options.key!);

  const stills: D6Still[] = [];
  let failure: unknown = null;
  for (const [position, frame] of views.entries()) {
    const earlier = views.slice(0, position);
    const before: D6Before = { face: frame.face ?? null, faceConfidence: frame.faceConfidence ?? null, call: recorded.get(frame.index)?.call ?? null };
    const still: D6Still = { index: frame.index, file: frame.image.file, truth: D6_TRUTH[frame.index] ?? null, request: null, skipped: null, before, after: null, fromEarlierRun: false };
    stills.push(still);
    if (frame.index < fromStill) {
      const done = earlierRun.get(frame.index);
      if (done) Object.assign(still, { request: done.request, after: done.after, fromEarlierRun: true });
      else still.skipped = `before --from-still ${fromStill}: not sent in this run, no earlier answer`;
      continue;
    }
    if (failure) { still.skipped = 'the run stopped at an earlier call'; continue; }
    if (!frame.mask || !existsSync(join(options.capture, frame.mask.file))) { still.skipped = 'NO_MASK: never sent whole (CLO row (c))'; continue; }
    const made = await d6Crop(readFileSync(join(options.capture, frame.image.file)), new Uint8Array(readFileSync(join(options.capture, frame.mask.file))),
      frame.mask.width, frame.mask.height, frame.transform);
    if (!made) { still.skipped = 'NO_MASK: an empty or malformed mask, never sent whole (CLO row (c))'; continue; }
    if (Math.max(made.width, made.height) > 1024 || made.jpeg.length > 1024 * 1024) { still.skipped = 'over the route\'s image limits'; continue; }
    const name = `${String(frame.index).padStart(3, '0')}.jpg`;
    writeFileSync(join(crops, name), made.jpeg);

    // The phone's requestGuide: what it had counted before this still.
    // Every face but `unknown` is a side (CaptureFace minus unknown is inside CaptureSide).
    const sidesSeen = sidesOrder(earlier.flatMap((f) => (f.face && f.face !== 'unknown' ? [f.face as CaptureSide] : [])));
    const partsSeen = FIT_PART_ROLES.filter((role) => earlier.some((f) => recorded.get(f.index)?.parts.includes(role)));
    const request = parseCaptureAiRequest({ kind: 'guide', locale: 'tr', coverage: { sidesSeen, partsSeen }, parts });
    if (!request) throw new Error('the guide request does not pass the route\'s reader');
    const { system, text } = captureAiPrompt(request, 1);
    const data = made.jpeg.toString('base64');
    const body = captureAiMessageBody(system, text, [{ data }]);
    still.request = {
      width: made.width, height: made.height, turns: made.turns, crop: made.crop, orientation: made.orientation, jpegBytes: made.jpeg.length,
      base64Chars: data.length, systemChars: system.length, textChars: text.length, bodyBytes: Buffer.byteLength(JSON.stringify(body)), sidesSeen, partsSeen,
    };
    const size = `${name}: ${made.width}×${made.height} px (turns ${made.turns}), ${made.jpeg.length} B JPEG, body ${still.request.bodyBytes} B (system ${system.length}, text ${text.length} chars)`;
    if (!transport) { log(`[D6] dry run ${size}; nothing sent, 0 USD`); continue; }

    const reserved = reserve(ledgerPath, 'D6', D6_BOUND_USD, `${manifest.captureId.slice(0, 8)} still ${frame.index}: guide`);
    log(reserved.line);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), D6_TIMEOUT_MS);
    const started = performance.now();
    let message: D6Message;
    try {
      message = await transport.create(body, { signal: controller.signal, timeout: D6_TIMEOUT_MS });
    } catch (error) {
      // The provider may have billed part of it: the bound stays as spent.
      failure = error;
      still.skipped = `the call failed (${error instanceof Error ? error.name : 'error'}); its bound stays in the ledger`;
      continue;
    } finally {
      clearTimeout(timer);
    }
    const ms = Math.max(0, Math.round(performance.now() - started));
    const usage: D6Usage = { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens,
      cacheReadTokens: message.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0 };
    let usd = D6_BOUND_USD;
    try { usd = usdOfUsage(usage); } catch { /* usage the price table cannot read: the bound stays */ }
    const texts = message.content.filter((block) => block.type === 'text').map((block) => block.text ?? '');
    const answerText = message.stop_reason === 'end_turn' && texts.length > 0 ? texts.join('') : null;
    const reading = answerText === null ? null : readCaptureAiAnswer('guide', answerText, 1);
    const view = reading?.views[0] ?? null;
    const answer = reading?.answer as CaptureGuidance | undefined;
    settle(ledgerPath, reserved.index, usd, `${manifest.captureId.slice(0, 8)} still ${frame.index}: guide ${reading ? 'ok' : 'invalid answer'} ${ms} ms`);
    still.after = {
      view: view?.view ?? null, frontEdge: view?.frontEdge ?? null, faceConfidence: view?.faceConfidence ?? null,
      face: answer?.face ?? null, faceYawDeg: answer?.faceYawDeg ?? null, next: answer?.next ?? null,
      outcome: reading ? 'ok' : 'invalid_answer', stop: message.stop_reason, text: answerText,
      tokens: { input: usage.inputTokens, output: usage.outputTokens }, usd, ms,
    };
    log(`[D6] ${size}: ${view ? `${view.view}/${view.frontEdge} ${view.faceConfidence} → ${answer!.face}` : 'invalid answer'}; ${usage.inputTokens} in / ${usage.outputTokens} out = ${usd.toFixed(6)} USD, ${ms} ms`);
  }

  const report: D6Report = { experiment: 'D6', captureId: manifest.captureId, dryRun: options.dryRun, model: CAPTURE_AI_MODEL, boundUsdPerCall: D6_BOUND_USD, fromStill, stills, counts: d6Counts(stills) };
  mkdirSync(options.out, { recursive: true });
  writeFileSync(join(options.out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(options.out, 'report.md'), d6Markdown(report));
  if (failure) {
    const at = stills.find((s) => s.skipped?.startsWith('the call failed'))?.index;
    throw new Error(`a call failed at still ${at}; the report has what ran, the bound stays in the ledger; no retry was made: resume with --from-still ${at}`);
  }
  return report;
}

/** Counts per still (one run, 6 side views: no percentages). */
export function d6Counts(stills: readonly D6Still[]): D6Counts {
  const judged = stills.filter((s) => s.truth);
  const side = judged.filter((s) => s.truth!.view === 'side');
  const calls = stills.filter((s) => s.after);
  const usd = calls.reduce((sum, s) => sum + s.after!.usd, 0);
  return {
    stills: judged.length, sideViews: side.length,
    before: { face: judged.filter((s) => s.before.face === s.truth!.face).length, faceSide: side.filter((s) => s.before.face === s.truth!.face).length },
    after: calls.length === 0 ? null : {
      calls: calls.length,
      face: judged.filter((s) => s.after?.face === s.truth!.face).length,
      faceSide: side.filter((s) => s.after?.face === s.truth!.face).length,
      view: judged.filter((s) => s.after?.view === s.truth!.view).length,
      frontEdgeSide: side.filter((s) => s.after?.frontEdge === s.truth!.frontEdge).length,
      invalid: calls.filter((s) => s.after!.outcome === 'invalid_answer').length,
    },
    usd, meanMs: calls.length === 0 ? null : Math.round(calls.reduce((sum, s) => sum + s.after!.ms, 0) / calls.length),
  };
}

function d6Markdown(report: D6Report): string {
  const c = report.counts;
  const cell = (value: unknown) => (value === null || value === undefined ? '–' : String(value));
  const rows = report.stills.map((s) => {
    const r = s.request;
    const a = s.after;
    return `| ${s.index} | ${s.truth ? `${s.truth.view} / ${s.truth.frontEdge} → **${s.truth.face}**` : '–'} | ${cell(s.before.face)} ${cell(s.before.faceConfidence)}${s.before.call ? ` (${s.before.call.kind})` : ''} | `
      + `${a ? `${cell(a.view)} / ${cell(a.frontEdge)} ${cell(a.faceConfidence)} → **${cell(a.face)}**${s.fromEarlierRun ? ' (earlier run)' : ''}` : cell(s.skipped ?? (report.dryRun ? 'dry run' : null))} | `
      + `${a ? `${a.tokens.input} / ${a.tokens.output}` : '–'} | ${a ? a.usd.toFixed(6) : '–'} | ${a ? a.ms : '–'} | ${r ? `${r.width}×${r.height}, ${r.jpegBytes} B, body ${r.bodyBytes} B` : '–'} |`;
  });
  return [
    `# OC-12 D6: the face from the front edge (${report.dryRun ? 'dry run, nothing sent' : report.model})`,
    '',
    `Capture ${report.captureId}. Bound per call ${report.boundUsdPerCall.toFixed(6)} USD. Ground truth: §22.5 (from the photos and the depth-derived turn).`,
    ...(report.fromStill > 0 ? ['', `Resumed with --from-still ${report.fromStill}: the stills before it were not sent again; their answers are carried over from the earlier run's report.`] : []),
    '',
    'No retries: the SDK client and every call have `maxRetries: 0`, and each still is sent once; a failed call keeps its bound in the ledger and stops the run (resume with `--from-still N`).',
    '',
    'Confounds (§22.6). They affect `next`, not `view` / `frontEdge` (and so not the face):',
    '',
    '- `sidesSeen` comes from the old recorded labels (device test 4: never `right`, three stills wrongly `left`), not from the truth.',
    '- Still 1\'s `partsSeen` includes recognise\'s template parts (the recorded recognise call covered stills 0–1).',
    '- Stills 0–1 are sent as guide calls (on the phone recognise labelled them), so recognise is not measured here.',
    '',
    '| Still | Truth (view / front edge → face) | Before (recorded) | After (view / front edge conf → face) | Tokens in / out | USD | ms | Request |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    `- Before: ${c.before.face} of ${c.stills} faces right, ${c.before.faceSide} of ${c.sideViews} side views (stills 0–1 were labelled by recognise, the rest by guide).`,
    c.after
      ? `- After: ${c.after.face} of ${c.stills} faces right, ${c.after.faceSide} of ${c.sideViews} side views; view right ${c.after.view} of ${c.stills}; front edge right on ${c.after.frontEdgeSide} of ${c.sideViews} side views; ${c.after.invalid} invalid answers in ${c.after.calls} calls.`
      : '- After: no call was made.',
    `- Cost ${c.usd.toFixed(6)} USD${c.meanMs === null ? '' : `, mean ${c.meanMs} ms a call`}. One run: counts, no percentages.`,
    '',
  ].join('\n');
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const capture = arg('capture');
  const diagnostics = arg('diagnostics');
  const out = resolve(arg('out') ?? D6_DEFAULT_OUT);
  if (!capture) { console.error('--capture <dir> is required'); process.exit(2); }
  // The crops are the owner's photos: inside this repo they go only under the git-ignored oc12-experiments-out/.
  const inRepo = relative(REPO, out);
  if (!inRepo.startsWith('..') && !(inRepo === 'oc12-experiments-out' || inRepo.startsWith(`oc12-experiments-out${sep}`))) {
    console.error('[D6] --out inside the repo must be under oc12-experiments-out/ (git-ignored)'); process.exit(2);
  }
  // §22.6: a flag with no number is NaN, which runD6 refuses (never "from the start" by accident).
  const fromStill = process.argv.includes('--from-still') ? Number(arg('from-still') ?? Number.NaN) : 0;
  runD6({ capture: resolve(capture), diagnostics: diagnostics ? resolve(diagnostics) : undefined, out, dryRun: process.argv.includes('--dry-run'),
    ownCaptures: process.argv.includes('--own-captures'), key: process.env.ANTHROPIC_API_KEY || undefined,
    ledger: process.env.OC12_LEDGER || undefined, fromStill }).then(
    (report) => {
      const c = report.counts;
      console.info(`[D6] ${report.stills.length} stills; before ${c.before.face}/${c.stills} (sides ${c.before.faceSide}/${c.sideViews})`
        + (c.after ? `; after ${c.after.face}/${c.stills} (sides ${c.after.faceSide}/${c.sideViews}), ${c.usd.toFixed(6)} USD` : '; no call made')
        + `; report in ${out}`);
    },
    (error: unknown) => { console.error(`[D6] stopped: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); },
  );
}
