import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { useSession } from '../auth/session';
import { PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED } from './unreadSentences';

/**
 * OC-12 S4R (docs/tasks/capture/OC-12-measured-skeleton.md §12, plan rule 39 d): the test-stack guided product capture
 * on a LiDAR iPhone (ARKit). Its stills, LiDAR depth, confidence and product masks stay on the phone
 * (Documents/ProductDepth/<sha256(owner)>/<captureId>/) behind `manifest.json`, manifest v2 (§12.3). The server reads the
 * same JSON with `packages/photo-model/src/fit/capture.ts`; both readers are tested against the one shared fixture
 * `packages/photo-model/src/fit/__fixtures__/capture-manifest-v2.json` and its invalid cases.
 *
 * Conventions of the stored files (ProductDepthCaptureStore.swift):
 * - `NNN` is the zero-based frame index in three digits (`000.jpg` is frame 0).
 * - The JPEG is in the camera sensor's own landscape orientation, never rotated; `image.source` is `high_resolution`
 *   (`ARSession.captureHighResolutionFrame`) or `preview` (the fallback: `ARFrame.capturedImage`).
 * - `intrinsics` are `[fx, fy, cx, cy]` in the JPEG's pixels; `transform` is the still's camera-to-world matrix (ARKit
 *   camera axes: +x right, +y up, -z forward), column-major.
 * - `.depth` is little-endian Float32 metres, row-major, `depth.width` x `depth.height`; it carries its own
 *   `intrinsics` (in depth pixels), `transform` and `timestamp`, because the depth may come from the preview frame just
 *   before the still. `.conf` is UInt8 (0 low, 1 medium, 2 high) of the same size; `.mask` is UInt8 (0 background,
 *   255 product) at `mask.width` x `mask.height`, covering the whole image.
 * - `segment` counts ARKit sessions: a resumed capture relocalises to the saved world map and continues in segment + 1.
 * - World metres, y up; `box.yaw` is the angle about +y from world +z to the product's front axis.
 */

export const PRODUCT_CAPTURE_SCHEMA_VERSION = 2;
export const PRODUCT_CAPTURE_MAX_FRAMES = 40;
/** OC-12 §20.4: `armchair` (a bergère or club chair) joins the three earlier templates. */
export const PRODUCT_CAPTURE_TEMPLATES = ['cantilever_chair', 'four_leg_chair', 'box_cabinet', 'armchair'] as const;
export const PRODUCT_CAPTURE_SIDES = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export const PRODUCT_CAPTURE_VIEW_TARGETS = ['front', 'side', 'three_quarter', 'seat_top', 'top'] as const;
export const PRODUCT_CAPTURE_CLOSEUP_TARGETS = ['closeup_joint', 'closeup_foot', 'closeup_detail'] as const;
export const PRODUCT_CAPTURE_TARGETS = [...PRODUCT_CAPTURE_VIEW_TARGETS, ...PRODUCT_CAPTURE_CLOSEUP_TARGETS, 'manual'] as const;
/**
 * OC-12 §21.2: a frame's optional label (packages/photo-model/src/fit/capture.ts `CAPTURE_FACES`). §23 P1.7: with the
 * bottom (the server's reader takes it since 3d4ef84d).
 */
export const PRODUCT_CAPTURE_FACES = ['front', 'back', 'left', 'right', 'top', 'bottom', 'unknown'] as const;
export type ProductCaptureFace = (typeof PRODUCT_CAPTURE_FACES)[number];

export type ProductCaptureTemplateId = (typeof PRODUCT_CAPTURE_TEMPLATES)[number];
export type ProductCaptureSide = (typeof PRODUCT_CAPTURE_SIDES)[number];
export type ProductCaptureTarget = (typeof PRODUCT_CAPTURE_TARGETS)[number];
/** A target a plan can ask for (every target but `manual`). */
export type ProductCapturePlannedTarget = Exclude<ProductCaptureTarget, 'manual'>;
export type ProductCaptureSize = { width: number; depth: number; height: number };

export type ProductCaptureFrame = {
  index: number;
  segment: number;
  role: 'view' | 'closeup';
  target: ProductCaptureTarget;
  part: string | null;
  image: { file: string; width: number; height: number; source: 'high_resolution' | 'preview' };
  depth: {
    file: string; width: number; height: number;
    intrinsics: [number, number, number, number]; transform: number[]; timestamp: number;
  } | null;
  confidence: { file: string } | null;
  mask: { file: string; width: number; height: number } | null;
  intrinsics: [number, number, number, number];
  transform: number[];
  light: { ambientIntensity: number; colorTemperature: number } | null;
  exposure: { durationS: number; offsetEV: number } | null;
  sharpness: number;
  timestamp: number;
  auto: boolean;
  /**
   * OC-12 §21.2-21.4, optional (absent in older manifests): the still's label, the AI's confidence of it (only with a
   * face, absent for the phone's own label) and the turn mode's product yaw (radians, about +y through the box centre).
   */
  face?: ProductCaptureFace;
  faceConfidence?: number;
  productYaw?: number;
  /**
   * Flow v3 review (the shared contract, optional): the turn epoch the still was shot in (an integer from 0; a new one
   * whenever the turn tracker restarts its reference), and with `productYaw` the tracker's floor-plane shift [x, z] (m).
   * `productYaw` is relative to the first still of its epoch.
   */
  turnEpoch?: number;
  productShift?: [number, number];
  /**
   * Flow v3 review round 2 (the shared contract, optional): the floor point [x, z] (world m) this frame's `productYaw` turns
   * about (the epoch's lock box centre), and `turnUnresolved` (only ever `true`): in "turn" or "both" the tracker ran on the
   * still (or should have) but did not accept, or the alignment was ambiguous, so it has no `productYaw`.
   */
  turnPivot?: [number, number];
  turnUnresolved?: true;
};
/** Flow v3 review: the vendor's start choice (the manifest's optional `captureMode`). */
export const PRODUCT_CAPTURE_MODES = ['walk', 'turn', 'both'] as const;
export type ProductCaptureMode = (typeof PRODUCT_CAPTURE_MODES)[number];
export type ProductCaptureBox = { centre: [number, number, number]; size: ProductCaptureSize; yaw: number; floorY: number };
export type ProductCaptureManifest = {
  schemaVersion: 2;
  captureId: string;
  createdAt: string;
  templateId: ProductCaptureTemplateId;
  device: { model: string };
  declared: ProductCaptureSize | null;
  againstWall: boolean;
  bottomVisible: boolean;
  materialHints: Record<string, string>;
  declaredUnseen: ProductCaptureSide[];
  notShot: ProductCapturePlannedTarget[];
  box: ProductCaptureBox | null;
  frames: ProductCaptureFrame[];
  /**
   * OC-12 §20 (capture flow v2): whether the vendor confirmed the template (the AI's line or a chip) and the size (the AR
   * measure lines' "Doğru"). Absent in a manifest written before §20 (its template was the form's own choice).
   */
  templateConfirmed?: boolean;
  sizeConfirmed?: boolean;
  /**
   * OC-14 template optional: the capture went on without a template (`templateId` is then the unconfirmed placeholder);
   * absent in a manifest written before it (false).
   */
  templateNone?: boolean;
  /** Flow v3 review: the vendor's start choice; absent in a manifest written before it. */
  captureMode?: ProductCaptureMode;
  /**
   * OC-12 §23 P1 follow-up 2: the sides the guided capture asked twice without getting them and dropped (the server
   * estimates them); never in `declaredUnseen` (that is "against a wall" or "not shot"). Absent when none.
   */
  droppedRequests?: ProductCaptureSide[];
};

/** The build flag (never `__DEV__`: the owner's own device build is a Debug build). Off unless set to `1`. */
export function productDepthCaptureEnabled(): boolean {
  return process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE === '1';
}

/**
 * OC-15 P2 §8: the vendor build's flag (`EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE=1`): the guided capture without the test
 * stack's recorder, diagnostics, AI and skeleton. Read inline so Expo inlines it. Off unless set to `1`.
 */
export function productPhotoCaptureEnabled(): boolean {
  return process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE === '1';
}

/**
 * OC-15 P2 §8.1: which guided capture this build runs. `test`: the old test-stack flag is on (whatever the new one says);
 * `vendor`: only the new flag; null: neither (no guided capture). The recorder, diagnostics and the skeleton card stay
 * on `productDepthCaptureEnabled()` alone, so they never run in a vendor build.
 */
export type GuidedCaptureBuild = 'test' | 'vendor';
export function guidedCaptureBuild(): GuidedCaptureBuild | null {
  if (productDepthCaptureEnabled()) return 'test';
  return productPhotoCaptureEnabled() ? 'vendor' : null;
}

/**
 * OC-15 P2 §8.2: the guided capture is open to this vendor (the VendorOverview entry and the screen's own guard): a guided
 * build on a LiDAR iPhone, an approved vendor (the photo-model routes are `@VendorScoped approved`) and, in the vendor
 * build, its sentences released (rule 29). `status` is the vendor's status (`VendorMe.status`), undefined while unknown.
 */
export function guidedEntryShown(status: string | undefined): boolean {
  const build = guidedCaptureBuild();
  return build !== null && status === 'APPROVED' && (build === 'test' || PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED) && isProductDepthCaptureSupported();
}

// MARK: - The manifest (the same rules as packages/photo-model/src/fit/capture.ts)

/** The native module's limit for a depth map's side (RoomDepthMap); a still is at most 8192 px on a side. */
const MAX_DEPTH_EDGE = 4096;
const MAX_IMAGE_EDGE = 8192;
/** A declared or measured size above this (m) is not a piece of furniture. */
const MAX_SIZE_M = 10;
const MAX_HINTS = 16;
const MAX_HINT_LENGTH = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PART = /^[a-z][a-z0-9_]{0,31}$/;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isEdge = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) <= max;
const isLength = (value: unknown): value is number => isFiniteNumber(value) && value > 0 && value <= MAX_SIZE_M;
const has = (value: Json, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const stem = (index: number) => String(index).padStart(3, '0');

function numbers(value: unknown, count: number): number[] | null {
  if (!Array.isArray(value) || value.length !== count) return null;
  const values: unknown[] = [...value];
  return values.every(isFiniteNumber) ? values : null;
}
function intrinsicsOf(value: unknown): [number, number, number, number] | null {
  const k = numbers(value, 4);
  return k && k[0]! > 0 && k[1]! > 0 ? [k[0]!, k[1]!, k[2]!, k[3]!] : null;
}
function sizeOf(value: unknown): ProductCaptureSize | null {
  return isRecord(value) && isLength(value.width) && isLength(value.depth) && isLength(value.height)
    ? { width: value.width, depth: value.depth, height: value.height } : null;
}
/** A list of distinct members of `list`; null otherwise. */
function distinct<T extends string>(list: readonly T[], value: unknown): T[] | null {
  if (!Array.isArray(value) || !value.every((item) => oneOf(list, item)) || new Set(value).size !== value.length) return null;
  return [...(value as T[])];
}
/** A required key whose value is null or passes `parse`; undefined marks a failure. */
function nullable<T>(record: Json, key: string, parse: (value: unknown) => T | null): T | null | undefined {
  if (!has(record, key)) return undefined;
  if (record[key] === null) return null;
  return parse(record[key]) ?? undefined;
}

function boxOf(value: unknown): ProductCaptureBox | null {
  if (!isRecord(value)) return null;
  const centre = numbers(value.centre, 3);
  const size = sizeOf(value.size);
  if (!centre || !size || !isFiniteNumber(value.yaw) || !isFiniteNumber(value.floorY)) return null;
  return { centre: [centre[0]!, centre[1]!, centre[2]!], size, yaw: value.yaw, floorY: value.floorY };
}

function hintsOf(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_HINTS) return null;
  const hints: Record<string, string> = {};
  for (const [part, hint] of entries) {
    if (!PART.test(part) || typeof hint !== 'string' || hint.trim().length === 0 || hint.length > MAX_HINT_LENGTH) return null;
    hints[part] = hint;
  }
  return hints;
}

function frameOf(value: unknown, position: number): ProductCaptureFrame | null {
  if (!isRecord(value) || value.index !== position) return null;
  const name = stem(position);
  const { segment, role, target, image, intrinsics, transform, sharpness, timestamp, auto } = value;
  if (!Number.isInteger(segment) || (segment as number) < 0) return null;
  if (role !== 'view' && role !== 'closeup') return null;
  if (!oneOf(PRODUCT_CAPTURE_TARGETS, target)) return null;
  if (oneOf(PRODUCT_CAPTURE_CLOSEUP_TARGETS, target) && role !== 'closeup') return null;
  if (oneOf(PRODUCT_CAPTURE_VIEW_TARGETS, target) && role !== 'view') return null;
  const part = nullable(value, 'part', (p) => (typeof p === 'string' && PART.test(p) ? p : null));
  if (part === undefined) return null;
  if (!isRecord(image) || image.file !== `${name}.jpg` || !isEdge(image.width, MAX_IMAGE_EDGE) || !isEdge(image.height, MAX_IMAGE_EDGE)
    || (image.source !== 'high_resolution' && image.source !== 'preview')) return null;
  const depth = nullable(value, 'depth', (d) => {
    if (!isRecord(d) || d.file !== `${name}.depth` || !isEdge(d.width, MAX_DEPTH_EDGE) || !isEdge(d.height, MAX_DEPTH_EDGE)) return null;
    const k = intrinsicsOf(d.intrinsics);
    const m = numbers(d.transform, 16);
    if (!k || !m || !isFiniteNumber(d.timestamp) || d.timestamp < 0) return null;
    return { file: d.file, width: d.width, height: d.height, intrinsics: k, transform: m, timestamp: d.timestamp };
  });
  if (depth === undefined) return null;
  const confidence = nullable(value, 'confidence', (c) => (depth && isRecord(c) && c.file === `${name}.conf` ? { file: c.file } : null));
  if (confidence === undefined) return null;
  const mask = nullable(value, 'mask', (m) => (isRecord(m) && m.file === `${name}.mask` && isEdge(m.width, MAX_IMAGE_EDGE) && isEdge(m.height, MAX_IMAGE_EDGE)
    ? { file: m.file, width: m.width, height: m.height } : null));
  if (mask === undefined) return null;
  const k = intrinsicsOf(intrinsics);
  const m = numbers(transform, 16);
  if (!k || !m) return null;
  const light = nullable(value, 'light', (l) => (isRecord(l) && isFiniteNumber(l.ambientIntensity) && l.ambientIntensity >= 0
    && isFiniteNumber(l.colorTemperature) && l.colorTemperature > 0 ? { ambientIntensity: l.ambientIntensity, colorTemperature: l.colorTemperature } : null));
  if (light === undefined) return null;
  const exposure = nullable(value, 'exposure', (e) => (isRecord(e) && isFiniteNumber(e.durationS) && e.durationS > 0 && isFiniteNumber(e.offsetEV)
    ? { durationS: e.durationS, offsetEV: e.offsetEV } : null));
  if (exposure === undefined) return null;
  if (!isFiniteNumber(sharpness) || sharpness < 0 || !isFiniteNumber(timestamp) || timestamp < 0 || typeof auto !== 'boolean') return null;
  // §21.2/§21.4: the optional label and turn-mode yaw. Absent keys stay absent; a present key must be valid (no null), and
  // a confidence needs a face (as capture.ts).
  if (has(value, 'face') && !oneOf(PRODUCT_CAPTURE_FACES, value.face)) return null;
  if (has(value, 'faceConfidence') && (!has(value, 'face') || !isFiniteNumber(value.faceConfidence) || value.faceConfidence < 0 || value.faceConfidence > 1)) return null;
  if (has(value, 'productYaw') && !isFiniteNumber(value.productYaw)) return null;
  // Flow v3 review: the epoch (an integer from 0) and the shift ([x, z], finite), by the same rule.
  if (has(value, 'turnEpoch') && (!Number.isInteger(value.turnEpoch) || (value.turnEpoch as number) < 0)) return null;
  const shift = has(value, 'productShift') ? numbers(value.productShift, 2) : null;
  if (has(value, 'productShift') && !shift) return null;
  // Round 2: the pivot ([x, z], finite) and the unresolved flag (literal true only), by the same rule.
  const pivot = has(value, 'turnPivot') ? numbers(value.turnPivot, 2) : null;
  if (has(value, 'turnPivot') && !pivot) return null;
  if (has(value, 'turnUnresolved') && (value.turnUnresolved !== true || has(value, 'productYaw'))) return null;
  return {
    index: position, segment: segment as number, role, target, part,
    image: { file: image.file, width: image.width, height: image.height, source: image.source },
    depth, confidence, mask, intrinsics: k, transform: m, light, exposure, sharpness, timestamp, auto,
    ...(has(value, 'face') ? { face: value.face as ProductCaptureFace } : {}),
    ...(has(value, 'faceConfidence') ? { faceConfidence: value.faceConfidence as number } : {}),
    ...(has(value, 'productYaw') ? { productYaw: value.productYaw as number } : {}),
    ...(has(value, 'turnEpoch') ? { turnEpoch: value.turnEpoch as number } : {}),
    ...(shift ? { productShift: [shift[0]!, shift[1]!] as [number, number] } : {}),
    ...(pivot ? { turnPivot: [pivot[0]!, pivot[1]!] as [number, number] } : {}),
    ...(has(value, 'turnUnresolved') ? { turnUnresolved: true as const } : {}),
  };
}

/**
 * The stored manifest v2, strictly (§12.3): schemaVersion 2, a lowercase UUID, an ISO date, a known template, a device
 * model, the form's answers, distinct unseen sides and not-shot targets, a box or null, and 1-40 frames in index order
 * whose files are named after their index. Every nullable key must be present. Unknown keys are dropped. Anything else
 * is null.
 */
export function parseProductCaptureManifest(json: string): ProductCaptureManifest | null {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  return productCaptureManifestOf(value);
}

export function productCaptureManifestOf(value: unknown): ProductCaptureManifest | null {
  const header = headerOf(value);
  if (!header || !isRecord(value)) return null;
  const { frames } = value;
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > PRODUCT_CAPTURE_MAX_FRAMES) return null;
  const parsed = frames.map(frameOf);
  if (parsed.some((frame) => frame === null)) return null;
  return { ...header, frames: parsed as ProductCaptureFrame[] };
}

/** Everything in the manifest but the frames, by the same rules; null when anything fails. */
function headerOf(value: unknown): Omit<ProductCaptureManifest, 'frames'> | null {
  if (!isRecord(value) || value.schemaVersion !== PRODUCT_CAPTURE_SCHEMA_VERSION) return null;
  const { captureId, createdAt, templateId, device, againstWall, bottomVisible } = value;
  if (typeof captureId !== 'string' || !UUID.test(captureId)) return null;
  if (typeof createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(createdAt) || !Number.isFinite(Date.parse(createdAt))) return null;
  if (!oneOf(PRODUCT_CAPTURE_TEMPLATES, templateId)) return null;
  if (!isRecord(device) || typeof device.model !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(device.model)) return null;
  const declared = nullable(value, 'declared', sizeOf);
  if (declared === undefined) return null;
  if (typeof againstWall !== 'boolean' || typeof bottomVisible !== 'boolean') return null;
  const materialHints = hintsOf(value.materialHints);
  const declaredUnseen = distinct(PRODUCT_CAPTURE_SIDES, value.declaredUnseen);
  const notShot = distinct(PRODUCT_CAPTURE_TARGETS.filter((t): t is ProductCapturePlannedTarget => t !== 'manual'), value.notShot);
  if (!materialHints || !declaredUnseen || !notShot) return null;
  const box = nullable(value, 'box', boxOf);
  if (box === undefined) return null;
  const confirmations = {
    ...(typeof value.templateConfirmed === 'boolean' ? { templateConfirmed: value.templateConfirmed } : {}),
    ...(typeof value.sizeConfirmed === 'boolean' ? { sizeConfirmed: value.sizeConfirmed } : {}),
    ...(typeof value.templateNone === 'boolean' ? { templateNone: value.templateNone } : {}),
  };
  // Flow v3 review: the start choice; a present key must be one of the three words.
  if (has(value, 'captureMode') && !oneOf(PRODUCT_CAPTURE_MODES, value.captureMode)) return null;
  // OC-12 §23 P1 follow-up 2: the dropped sides; a present key must be a list of distinct sides (null refused).
  const droppedRequests = has(value, 'droppedRequests') ? distinct(PRODUCT_CAPTURE_SIDES, value.droppedRequests) : undefined;
  if (droppedRequests === null) return null;
  return {
    schemaVersion: 2, captureId, createdAt, templateId, device: { model: device.model }, declared, againstWall, bottomVisible,
    materialHints, declaredUnseen, notShot, box, ...confirmations,
    ...(has(value, 'captureMode') ? { captureMode: value.captureMode as ProductCaptureMode } : {}),
    ...(droppedRequests ? { droppedRequests } : {}),
  };
}

/** Flow v3 review (finding 9): a still's label as the guided capture decided it (the AI's carries its confidence). */
export type ProductCaptureFrameLabel = { index: number; face: ProductCaptureFace; faceConfidence: number | null };

/**
 * Flow v3 review (finding 9): the manifest with the capture's labels on its frames. A label decided after the host ended
 * (an AI answer past its 4 s, or after "Bitir") never reached the stored manifest; the skeleton and submit requests carry
 * it. A label for no frame, or out of range, is left out; a phone label (no confidence) drops the frame's old confidence.
 */
export function manifestWithLabels(manifest: ProductCaptureManifest, labels: readonly ProductCaptureFrameLabel[]): ProductCaptureManifest {
  const byIndex = new Map(labels.filter((l) => oneOf(PRODUCT_CAPTURE_FACES, l.face)
    && (l.faceConfidence === null || (isFiniteNumber(l.faceConfidence) && l.faceConfidence >= 0 && l.faceConfidence <= 1))).map((l) => [l.index, l]));
  if (byIndex.size === 0) return manifest;
  return {
    ...manifest,
    frames: manifest.frames.map((frame) => {
      const label = byIndex.get(frame.index);
      if (!label) return frame;
      const { faceConfidence: _old, ...rest } = frame;
      return { ...rest, face: label.face, ...(label.faceConfidence !== null ? { faceConfidence: label.faceConfidence } : {}) };
    }),
  };
}

/**
 * A paused capture's draft (draft.json, phone only): the manifest's rules with `status: "draft"`, 0-40 frames and its
 * ARKit session count. OC-12 §20: `templateConfirmed` (the vendor confirmed the product type, by the AI's line or a chip)
 * and `sizeConfirmed` (the AR measure lines' "Doğru"); both false when absent (a draft written before §20).
 */
export type ProductCaptureDraft = Omit<ProductCaptureManifest, 'frames' | 'templateConfirmed' | 'sizeConfirmed' | 'templateNone'> & {
  status: 'draft'; segments: number; frames: ProductCaptureFrame[]; templateConfirmed: boolean; sizeConfirmed: boolean;
  /** OC-14 template optional: false when absent. */
  templateNone: boolean;
};

export function parseProductCaptureDraft(json: string): ProductCaptureDraft | null {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  const header = headerOf(value);
  if (!header || !isRecord(value) || value.status !== 'draft' || !Number.isInteger(value.segments) || (value.segments as number) < 1) return null;
  const { frames } = value;
  if (!Array.isArray(frames) || frames.length > PRODUCT_CAPTURE_MAX_FRAMES) return null;
  const parsed = frames.map(frameOf);
  if (parsed.some((frame) => frame === null)) return null;
  return { ...header, status: 'draft', segments: value.segments as number, frames: parsed as ProductCaptureFrame[],
    templateConfirmed: value.templateConfirmed === true, sizeConfirmed: value.sizeConfirmed === true, templateNone: value.templateNone === true };
}

// MARK: - The native bridge (the stored captures; the live session's functions are in guidedCapture.ts)

export type ProductCaptureEntry = {
  captureId: string; createdAt: string; frameCount: number; status: 'finished' | 'draft'; templateId: ProductCaptureTemplateId;
  /** OC-14 template optional: the capture goes on without a template (its `templateId` is the placeholder). */
  templateNone?: boolean;
  /** OC-15 P2 §14.2: the catalogue product the capture was started for (a lowercase UUID); absent without one. */
  productId?: string;
};

type ProductDepthModule = {
  isProductDepthCaptureSupported(): boolean;
  listProductDepthCaptures(ownerKey: string): Promise<unknown>;
  readProductDepthCaptureManifest(ownerKey: string, captureId: string): Promise<string>;
  readProductDepthCaptureDraft(ownerKey: string, captureId: string): Promise<string>;
  deleteProductDepthCapture(ownerKey: string, captureId: string): Promise<void>;
};
const FUNCTIONS = ['isProductDepthCaptureSupported', 'listProductDepthCaptures', 'readProductDepthCaptureManifest',
  'readProductDepthCaptureDraft', 'deleteProductDepthCapture'] as const;

/** The module only on iOS with every function present: an older dev client without them has no entry. */
function native(): ProductDepthModule | null {
  if (Platform.OS !== 'ios') return null;
  const mod = requireOptionalNativeModule<Partial<ProductDepthModule>>('KeyifCapabilities');
  return mod && FUNCTIONS.every((name) => typeof mod[name] === 'function') ? (mod as ProductDepthModule) : null;
}

export function unsupportedError(): Error {
  return Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
}

export function isProductDepthCaptureSupported(): boolean {
  try { return native()?.isProductDepthCaptureSupported() === true; } catch { return false; }
}

/** The owner's captures, newest first: finished ones and resumable drafts; none without the bridge. Malformed rows are left out. */
export async function listProductDepthCaptures(ownerKey: string): Promise<ProductCaptureEntry[]> {
  const mod = native();
  if (!mod) return [];
  const rows = await mod.listProductDepthCaptures(ownerKey);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => isRecord(row) && typeof row.captureId === 'string' && UUID.test(row.captureId)
    && typeof row.createdAt === 'string' && Number.isInteger(row.frameCount) && (row.frameCount as number) >= 0
    && (row.status === 'finished' || row.status === 'draft') && oneOf(PRODUCT_CAPTURE_TEMPLATES, row.templateId)
    ? [{ captureId: row.captureId, createdAt: row.createdAt, frameCount: row.frameCount as number, status: row.status, templateId: row.templateId,
      ...(row.templateNone === true ? { templateNone: true } : {}),
      ...(typeof row.productId === 'string' && UUID.test(row.productId) ? { productId: row.productId } : {}) }] : []);
}

/** The parsed manifest; null when it does not pass the parser. */
export async function readProductDepthManifest(ownerKey: string, captureId: string): Promise<ProductCaptureManifest | null> {
  const mod = native();
  if (!mod) throw unsupportedError();
  return parseProductCaptureManifest(await mod.readProductDepthCaptureManifest(ownerKey, captureId));
}

/** A paused capture's draft; null when it does not pass the parser. */
export async function readProductCaptureDraft(ownerKey: string, captureId: string): Promise<ProductCaptureDraft | null> {
  const mod = native();
  if (!mod) throw unsupportedError();
  return parseProductCaptureDraft(await mod.readProductDepthCaptureDraft(ownerKey, captureId));
}

export async function deleteProductDepthCapture(ownerKey: string, captureId: string): Promise<void> {
  const mod = native();
  if (!mod) throw unsupportedError();
  await mod.deleteProductDepthCapture(ownerKey, captureId);
}

/**
 * OC-12 S7 (the card's one request): the native `prepareProductDepthAppend`, which makes a FINISHED capture resumable for
 * one more still (its earlier frames untouched). Optional and outside the `FUNCTIONS` gate, like the file source.
 */
export function productCaptureAppendSource(): ((ownerKey: string, captureId: string) => Promise<void>) | null {
  const mod = native();
  const prepare = (mod as { prepareProductDepthAppend?: (ownerKey: string, captureId: string) => Promise<unknown> } | null)?.prepareProductDepthAppend;
  if (!mod || typeof prepare !== 'function') return null;
  return async (ownerKey, captureId) => { await prepare.call(mod, ownerKey, captureId); };
}

/** One stored file of a finished capture: its name (`000.depth`, `000.conf`) and a local `file://` URI. */
export type ProductCaptureFile = { name: string; uri: string };
const CAPTURE_FILE = /^\d{3}\.(depth|conf)$/;
/** OC-12 P2.5: the recorder's folder (`<Documents>/ProductDepthRecordings/`); no request ever reads a file under it. */
export const PRODUCT_DEPTH_RECORDINGS_DIR = 'ProductDepthRecordings';
/** P2.5: a URI under the recordings folder (any case, also percent-encoded), refused by every upload source. */
export function isRecordingUri(uri: string): boolean {
  let decoded = uri;
  try { decoded = decodeURIComponent(uri); } catch { /* the raw text is checked */ }
  return [uri, decoded].some((text) => text.toLowerCase().includes(PRODUCT_DEPTH_RECORDINGS_DIR.toLowerCase()));
}

/**
 * OC-12 S7a: the native source of a finished capture's depth and confidence files (`listProductDepthCaptureFiles`, added in
 * S7b). Optional and outside the `FUNCTIONS` gate, so an older dev client keeps the screen: without it this is null and
 * the skeleton request is not made. Rows that are not a depth or confidence file with a `file://` URI are left out.
 */
export function productCaptureFileSource(): ((ownerKey: string, captureId: string) => Promise<ProductCaptureFile[]>) | null {
  const mod = native();
  const list = (mod as { listProductDepthCaptureFiles?: (ownerKey: string, captureId: string) => Promise<unknown> } | null)?.listProductDepthCaptureFiles;
  if (!mod || typeof list !== 'function') return null;
  return async (ownerKey, captureId) => {
    const rows = await list.call(mod, ownerKey, captureId);
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row: unknown) => isRecord(row) && typeof row.name === 'string' && CAPTURE_FILE.test(row.name)
      && typeof row.uri === 'string' && row.uri.startsWith('file://') && !isRecordingUri(row.uri) ? [{ name: row.name, uri: row.uri }] : []);
  };
}

/**
 * OC-12 P2.5: one JS event into the capture's recording (`events.jsonl`, `source: 'js'`), the native
 * `productDepthRecordEvent`. False when the recording is off, the bridge is not there (an older native build) or it fails;
 * never throws.
 */
export async function recordProductDepthEvent(ownerKey: string, captureId: string, event: Record<string, unknown>): Promise<boolean> {
  try {
    const mod = Platform.OS === 'ios' ? requireOptionalNativeModule<{ productDepthRecordEvent?: (ownerKey: string, captureId: string, event: object) => Promise<unknown> }>('KeyifCapabilities') : null;
    const send = mod?.productDepthRecordEvent;
    if (typeof send !== 'function') return false;
    return (await send.call(mod, ownerKey, captureId, event)) === true;
  } catch { return false; }
}

/**
 * OC-12 P2.5 review I3: the native `deleteProductDepthRecordings`, which removes every recording of this owner (the
 * OBJECT_CAPTURE consent withdrawal). False without the method (an older native build), off iOS or when it throws.
 */
export async function deleteProductDepthRecordings(ownerKey: string): Promise<boolean> {
  try {
    const mod = Platform.OS === 'ios' ? requireOptionalNativeModule<{ deleteProductDepthRecordings?: (ownerKey: string) => Promise<unknown> }>('KeyifCapabilities') : null;
    const remove = mod?.deleteProductDepthRecordings;
    if (typeof remove !== 'function') return false;
    return (await remove.call(mod, ownerKey)) === true;
  } catch { return false; }
}

// MARK: - OC-15 P2 §4: the review grid's stills and their upload copies (photo set)

/** A finished capture's still for the review grid (`listProductDepthCaptureStills`): the original, never uploaded. */
export type ProductCaptureStill = {
  index: number;
  /** `NNN.jpg`. */
  name: string;
  /** The original still's `file://` URI (sensor landscape; show it turned by `turns`). */
  uri: string;
  role: 'view' | 'closeup';
  target: ProductCaptureTarget;
  face?: ProductCaptureFace;
  sharpness: number;
  auto: boolean;
  width: number;
  height: number;
  /** Counter-clockwise quarter turns (0-3) that make the still upright (native `productCaptureUprightTurns`). */
  turns: 0 | 1 | 2 | 3;
};
/** An upload copy (`prepareProductDepthUploadStills`): upright, at most 2048 px, a baseline JPEG under 2 MiB - 48 KiB. */
export type ProductCaptureUploadStill = { index: number; uri: string; bytes: number; width: number; height: number };
export type ProductCaptureStillSource = {
  /** The stills, malformed rows left out. */
  list(ownerKey: string, captureId: string): Promise<ProductCaptureStill[]>;
  /**
   * Writes the upload copies of 1-12 distinct still indices (the earlier copies are cleared first) and returns them in the
   * order asked. Rejects (`INVALID_RESPONSE`) unless every row is a pinned upload URI of the index asked: never a shorter
   * list that would misalign the slots. Rejects BUSY while the capture's upload is in flight (`markUploadInFlight`).
   */
  prepare(ownerKey: string, captureId: string, indices: readonly number[]): Promise<ProductCaptureUploadStill[]>;
  /** Removes the capture's upload copies (and forgets their pins). Rejects BUSY while the capture's upload is in flight. */
  clear(ownerKey: string, captureId: string): Promise<void>;
};

const STILL_FILE = /^\d{3}\.jpg$/;
const MAX_UPLOAD_STILLS = 12;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 - 48 * 1024;
/** The upload URIs the last `prepare` returned, per capture; `clear`, a failed `prepare` and a session change forget them. */
const preparedUris = new Map<string, Set<string>>();
/**
 * Captures whose upload copies are being sent (`markUploadInFlight`). The copies have fixed names (`upload/NNN.jpg`), so a
 * `prepare` or `clear` during the upload would replace or remove the files the request is reading: both refuse (BUSY).
 */
const uploadsInFlight = new Set<string>();

/** OC-15 P2 §14.6: the photo-set upload marks its capture while it sends the copies (true) and when it ends (false). */
export function markUploadInFlight(captureId: string, inFlight: boolean): void {
  if (inFlight) uploadsInFlight.add(captureId);
  else uploadsInFlight.delete(captureId);
}

/** Forgets every pinned upload URI and in-flight mark (sign-out, account switch). */
export function resetPreparedUploads(): void {
  preparedUris.clear();
  uploadsInFlight.clear();
}

// Sign-out and account switches drop the previous owner's pins (token refreshes keep the same id), as consentDeclines.ts.
// Guarded: tests that mock the session without `subscribe` still load this module.
if (typeof useSession.subscribe === 'function') {
  useSession.subscribe((state, previous) => {
    if (state.principal?.id !== previous.principal?.id) resetPreparedUploads();
  });
}

function uploadBusy(captureId: string): void {
  if (uploadsInFlight.has(captureId)) throw Object.assign(new Error('BUSY'), { code: 'BUSY' });
}

/**
 * OC-15 P2 §14.6: the shape of an upload copy's URI: `file://…/<captureId>/upload/NNN.jpg`, never a recording, no `.` or
 * `..` segment (also percent-encoded), no query or fragment. The original stills (`…/<captureId>/NNN.jpg`) never match.
 */
export function isProductCaptureUploadUri(captureId: string, uri: string): boolean {
  if (typeof captureId !== 'string' || !UUID.test(captureId) || typeof uri !== 'string') return false;
  if (!uri.startsWith('file:///') || uri.includes('?') || uri.includes('#') || isRecordingUri(uri)) return false;
  let decoded: string;
  try { decoded = decodeURIComponent(uri); } catch { return false; }
  if ([uri, decoded].some((text) => text.split('/').some((segment) => segment === '..' || segment === '.'))) return false;
  return new RegExp(`/${captureId}/upload/\\d{3}\\.jpg$`).test(uri);
}

/**
 * OC-15 P2 §14.6: the only URIs the photo-set upload may send: an upload copy's shape (`isProductCaptureUploadUri`) AND
 * returned by this capture's latest `prepare` (not cleared since).
 */
export function isPreparedUploadUri(captureId: string, uri: string): boolean {
  return isProductCaptureUploadUri(captureId, uri) && preparedUris.get(captureId)?.has(uri) === true;
}

function stillOf(row: unknown): ProductCaptureStill | null {
  if (!isRecord(row) || !Number.isInteger(row.index) || (row.index as number) < 0 || (row.index as number) >= PRODUCT_CAPTURE_MAX_FRAMES) return null;
  const index = row.index as number;
  if (typeof row.name !== 'string' || !STILL_FILE.test(row.name) || row.name !== `${stem(index)}.jpg`) return null;
  if (typeof row.uri !== 'string' || !row.uri.startsWith('file://') || !row.uri.endsWith(`/${row.name}`) || isRecordingUri(row.uri)) return null;
  if ((row.role !== 'view' && row.role !== 'closeup') || !oneOf(PRODUCT_CAPTURE_TARGETS, row.target)) return null;
  if (has(row, 'face') && !oneOf(PRODUCT_CAPTURE_FACES, row.face)) return null;
  if (!isFiniteNumber(row.sharpness) || row.sharpness < 0 || typeof row.auto !== 'boolean') return null;
  if (!isEdge(row.width, MAX_IMAGE_EDGE) || !isEdge(row.height, MAX_IMAGE_EDGE)) return null;
  if (row.turns !== 0 && row.turns !== 1 && row.turns !== 2 && row.turns !== 3) return null;
  return {
    index, name: row.name, uri: row.uri, role: row.role, target: row.target,
    ...(has(row, 'face') ? { face: row.face as ProductCaptureFace } : {}),
    sharpness: row.sharpness, auto: row.auto, width: row.width, height: row.height, turns: row.turns,
  };
}

function invalidResponse(): Error {
  return Object.assign(new Error('INVALID_RESPONSE'), { code: 'INVALID_RESPONSE' });
}

type StillModule = {
  listProductDepthCaptureStills(ownerKey: string, captureId: string): Promise<unknown>;
  prepareProductDepthUploadStills(ownerKey: string, captureId: string, indices: number[]): Promise<unknown>;
  clearProductDepthUploadStills(ownerKey: string, captureId: string): Promise<unknown>;
};

/**
 * OC-15 P2 §4.4: the native stills and upload copies (`listProductDepthCaptureStills`, `prepareProductDepthUploadStills`,
 * `clearProductDepthUploadStills`). Optional and outside the `FUNCTIONS` gate, like `productCaptureFileSource`: null when
 * the native build lacks any of the three (no photo-set upload then).
 */
export function productCaptureStillSource(): ProductCaptureStillSource | null {
  const mod = native() as (ProductDepthModule & Partial<StillModule>) | null;
  if (!mod || typeof mod.listProductDepthCaptureStills !== 'function' || typeof mod.prepareProductDepthUploadStills !== 'function'
    || typeof mod.clearProductDepthUploadStills !== 'function') return null;
  const { listProductDepthCaptureStills: list, prepareProductDepthUploadStills: prepare, clearProductDepthUploadStills: clear } = mod;
  return {
    async list(ownerKey, captureId) {
      const rows = await list.call(mod, ownerKey, captureId);
      if (!Array.isArray(rows)) return [];
      return rows.flatMap((row: unknown) => { const still = stillOf(row); return still ? [still] : []; });
    },
    async prepare(ownerKey, captureId, indices) {
      if (!UUID.test(captureId) || indices.length < 1 || indices.length > MAX_UPLOAD_STILLS || new Set(indices).size !== indices.length
        || !indices.every((i) => Number.isInteger(i) && i >= 0 && i < PRODUCT_CAPTURE_MAX_FRAMES)) {
        throw Object.assign(new Error('INVALID_ARGUMENT'), { code: 'INVALID_ARGUMENT' });
      }
      uploadBusy(captureId);
      preparedUris.delete(captureId);
      const rows = await prepare.call(mod, ownerKey, captureId, [...indices]);
      const out: ProductCaptureUploadStill[] = [];
      if (Array.isArray(rows) && rows.length === indices.length) {
        rows.forEach((row: unknown, position) => {
          if (isRecord(row) && row.index === indices[position] && typeof row.uri === 'string' && isProductCaptureUploadUri(captureId, row.uri)
            && row.uri.endsWith(`/upload/${stem(indices[position]!)}.jpg`) && Number.isInteger(row.bytes) && (row.bytes as number) > 0
            && (row.bytes as number) <= MAX_UPLOAD_BYTES && isEdge(row.width, 2048) && isEdge(row.height, 2048)) {
            out.push({ index: row.index as number, uri: row.uri, bytes: row.bytes as number, width: row.width, height: row.height });
          }
        });
      }
      if (out.length !== indices.length) {
        await clear.call(mod, ownerKey, captureId).catch(() => undefined);
        throw invalidResponse();
      }
      preparedUris.set(captureId, new Set(out.map((still) => still.uri)));
      return out;
    },
    async clear(ownerKey, captureId) {
      uploadBusy(captureId);
      preparedUris.delete(captureId);
      await clear.call(mod, ownerKey, captureId);
    },
  };
}
