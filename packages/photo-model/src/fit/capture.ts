/**
 * OC-12 S4R-1: the server's reader of the phone's capture manifest v2 (docs/tasks/capture/OC-12-measured-skeleton.md
 * §12.3) and the converter of its depth frames to `DepthFrame` (`depth.ts`). Pure: it is given the JSON and the files'
 * bytes, it reads nothing itself.
 *
 * The rules are the same as the phone's reader (`apps/mobile/src/objectCapture/depthCapture.ts`,
 * `parseProductCaptureManifest`); both are tested against `__fixtures__/capture-manifest-v2.json` and the invalid cases
 * in `__fixtures__/capture-manifest-v2.invalid.json`. A change here is made there too.
 *
 * Conventions (ProductDepthCaptureStore.swift on the phone):
 * - `NNN` is the zero-based frame index in three digits; `NNN.jpg` is in the sensor's landscape orientation, never rotated.
 * - A frame's `intrinsics` are `[fx, fy, cx, cy]` in its JPEG's pixels and `transform` is the still's camera-to-world
 *   matrix, column-major (ARKit camera axes: +x right, +y up, −z forward).
 * - `NNN.depth` is little-endian Float32 metres, row-major. Its own `intrinsics` are in depth pixels and its own
 *   `transform` and `timestamp` are the frame the depth came from (the still's, or the preview frame just before it).
 *   `NNN.conf` is UInt8 (0 low, 1 medium, 2 high) of the same size. `NNN.mask` is UInt8 (0 background, 255 product).
 * - `segment` counts ARKit sessions of one capture (a resume relocalises to the saved world map).
 */
import type { DepthFrame } from './depth.js';

export const CAPTURE_SCHEMA_VERSION = 2;
export const CAPTURE_MAX_FRAMES = 40;
export const CAPTURE_TEMPLATES = ['cantilever_chair', 'four_leg_chair', 'box_cabinet', 'armchair'] as const;
export const CAPTURE_SIDES = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
/**
 * OC-12 §21.2: the side of the product a still mostly shows, named as by a person facing the product's front (left and
 * right are that person's), or `unknown`. The AI's labels (`capture-ai.ts`) and a frame's optional `face` use this list.
 * OC-12 §23 P1.7: `bottom` (the underside, seen from below) too, so a still of the underside can be labelled.
 */
export const CAPTURE_FACES = ['front', 'back', 'left', 'right', 'top', 'bottom', 'unknown'] as const;
export const CAPTURE_VIEW_TARGETS = ['front', 'side', 'three_quarter', 'seat_top', 'top'] as const;
export const CAPTURE_CLOSEUP_TARGETS = ['closeup_joint', 'closeup_foot', 'closeup_detail'] as const;
export const CAPTURE_TARGETS = [...CAPTURE_VIEW_TARGETS, ...CAPTURE_CLOSEUP_TARGETS, 'manual'] as const;
/**
 * OC-12 §21.9: how the vendor chose to shoot (§21.3): walking round a product that stays, turning the product in front
 * of a phone that stays, or both (the phone's default). Optional on the manifest; absent in older manifests.
 */
export const CAPTURE_MODES = ['walk', 'turn', 'both'] as const;

export type CaptureTemplateId = (typeof CAPTURE_TEMPLATES)[number];
export type CaptureSide = (typeof CAPTURE_SIDES)[number];
export type CaptureFace = (typeof CAPTURE_FACES)[number];
export type CaptureTarget = (typeof CAPTURE_TARGETS)[number];
export type CaptureMode = (typeof CAPTURE_MODES)[number];
export type CapturePlannedTarget = Exclude<CaptureTarget, 'manual'>;
export interface CaptureSize { width: number; depth: number; height: number }

export interface CaptureDepth {
  file: string;
  width: number;
  height: number;
  /** fx, fy, cx, cy in depth-map pixels. */
  intrinsics: [number, number, number, number];
  transform: number[];
  timestamp: number;
}

export interface CaptureFrame {
  index: number;
  segment: number;
  role: 'view' | 'closeup';
  target: CaptureTarget;
  part: string | null;
  image: { file: string; width: number; height: number; source: 'high_resolution' | 'preview' };
  depth: CaptureDepth | null;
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
   * §21.2, optional (absent in older manifests, and then omitted here): the still's label. A key that is present must be
   * valid; null is refused.
   */
  face?: CaptureFace;
  /** §21.2, optional: the AI's confidence of `face`, 0–1; only with `face` (absent when the label is the phone's own). */
  faceConfidence?: number;
  /**
   * §21.3/§21.4/§21.9, optional: the phone's turn-mode estimate of the product's yaw at this still (radians, finite), in
   * the world frame, right-handed about +y through the locked box centre c (the same sense as `box.yaw`), relative to the
   * first still of its `turnEpoch`.
   */
  productYaw?: number;
  /**
   * §21.9, optional: the turn tracker's epoch (an integer ≥ 0). A new epoch starts whenever the phone's turn tracker
   * restarts its reference (a retry, a new tap, a re-measure, a resume, an append). Absent: epoch 0.
   */
  turnEpoch?: number;
  /**
   * §21.9, optional: the phone's floor-plane shift of the product `[x, z]` (metres, finite) relative to the first still
   * of its epoch, in the convention of `productYaw`: a product point p of that still is at
   * R_y(productYaw)·(p − c) + c + (x, 0, z) in this one. Absent: no shift known.
   */
  productShift?: [number, number];
  /**
   * §21.10, optional: the world floor point `[x, z]` (metres, finite) this frame's `productYaw` turns about: the lock
   * centre at the time of its epoch. When present, the server uses it instead of the manifest box centre for this
   * frame's phone pose (a re-lock moves the centre between epochs). Absent: the box centre.
   */
  turnPivot?: [number, number];
  /**
   * §21.10, optional, only the literal `true`: the phone's turn tracker ran on this still (turn or both mode) but did
   * not accept, or was ambiguous, so the still has no `productYaw`. Absent: nothing to say.
   */
  turnUnresolved?: true;
}

export interface CaptureBox { centre: [number, number, number]; size: CaptureSize; yaw: number; floorY: number }

export interface CaptureManifest {
  schemaVersion: 2;
  captureId: string;
  createdAt: string;
  templateId: CaptureTemplateId;
  device: { model: string };
  declared: CaptureSize | null;
  againstWall: boolean;
  bottomVisible: boolean;
  materialHints: Record<string, string>;
  declaredUnseen: CaptureSide[];
  notShot: CapturePlannedTarget[];
  box: CaptureBox | null;
  frames: CaptureFrame[];
  /** §21.9, optional: the vendor's shooting mode (absent in older manifests, and then omitted here). */
  captureMode?: CaptureMode;
  /**
   * OC-12 §23 P1 follow-up 2, optional: the sides the guided capture asked for and dropped (a unique list of sides; the
   * phone writes it only when not empty, absent in older manifests and then omitted here). Never `declaredUnseen`.
   */
  droppedRequests?: CaptureSide[];
}

const MAX_DEPTH_EDGE = 4096;
const MAX_IMAGE_EDGE = 8192;
const MAX_SIZE_M = 10;
const MAX_HINTS = 16;
const MAX_HINT_LENGTH = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PART = /^[a-z][a-z0-9_]{0,31}$/;
const PLANNED_TARGETS = CAPTURE_TARGETS.filter((t): t is CapturePlannedTarget => t !== 'manual');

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
function sizeOf(value: unknown): CaptureSize | null {
  return isRecord(value) && isLength(value.width) && isLength(value.depth) && isLength(value.height)
    ? { width: value.width, depth: value.depth, height: value.height } : null;
}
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

function boxOf(value: unknown): CaptureBox | null {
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

function frameOf(value: unknown, position: number): CaptureFrame | null {
  if (!isRecord(value) || value.index !== position) return null;
  const name = stem(position);
  const { segment, role, target, image, intrinsics, transform, sharpness, timestamp, auto } = value;
  if (!Number.isInteger(segment) || (segment as number) < 0) return null;
  if (role !== 'view' && role !== 'closeup') return null;
  if (!oneOf(CAPTURE_TARGETS, target)) return null;
  if (oneOf(CAPTURE_CLOSEUP_TARGETS, target) && role !== 'closeup') return null;
  if (oneOf(CAPTURE_VIEW_TARGETS, target) && role !== 'view') return null;
  const part = nullable(value, 'part', (p) => (typeof p === 'string' && PART.test(p) ? p : null));
  if (part === undefined) return null;
  if (!isRecord(image) || image.file !== `${name}.jpg` || !isEdge(image.width, MAX_IMAGE_EDGE) || !isEdge(image.height, MAX_IMAGE_EDGE)
    || (image.source !== 'high_resolution' && image.source !== 'preview')) return null;
  const depth = nullable(value, 'depth', (d): CaptureDepth | null => {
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
  // §21.2/§21.4: the optional label and the turn-mode yaw. Absent keys stay absent; a present key must be valid (no null).
  if (has(value, 'face') && !oneOf(CAPTURE_FACES, value.face)) return null;
  if (has(value, 'faceConfidence') && (!has(value, 'face') || !isFiniteNumber(value.faceConfidence) || value.faceConfidence < 0 || value.faceConfidence > 1)) return null;
  if (has(value, 'productYaw') && !isFiniteNumber(value.productYaw)) return null;
  // §21.9: the turn tracker's epoch and the product's floor shift. Absent keys stay absent; null is refused.
  if (has(value, 'turnEpoch') && !(Number.isInteger(value.turnEpoch) && (value.turnEpoch as number) >= 0)) return null;
  const productShift = has(value, 'productShift') ? numbers(value.productShift, 2) : undefined;
  if (productShift === null) return null;
  // §21.10: the turn's pivot and the tracker's unresolved flag. Absent keys stay absent; null is refused.
  const turnPivot = has(value, 'turnPivot') ? numbers(value.turnPivot, 2) : undefined;
  if (turnPivot === null) return null;
  if (has(value, 'turnUnresolved') && (value.turnUnresolved !== true || has(value, 'productYaw'))) return null;
  return {
    index: position, segment: segment as number, role, target, part,
    image: { file: image.file, width: image.width, height: image.height, source: image.source },
    depth, confidence, mask, intrinsics: k, transform: m, light, exposure, sharpness, timestamp, auto,
    ...(has(value, 'face') ? { face: value.face as CaptureFace } : {}),
    ...(has(value, 'faceConfidence') ? { faceConfidence: value.faceConfidence as number } : {}),
    ...(has(value, 'productYaw') ? { productYaw: value.productYaw as number } : {}),
    ...(has(value, 'turnEpoch') ? { turnEpoch: value.turnEpoch as number } : {}),
    ...(productShift ? { productShift: [productShift[0]!, productShift[1]!] as [number, number] } : {}),
    ...(turnPivot ? { turnPivot: [turnPivot[0]!, turnPivot[1]!] as [number, number] } : {}),
    ...(has(value, 'turnUnresolved') ? { turnUnresolved: true as const } : {}),
  };
}

/** The manifest v2 from its JSON text, strictly (the phone's rules); null when it does not pass. */
export function parseCaptureManifest(json: string): CaptureManifest | null {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  return captureManifestOf(value);
}

/** The manifest v2 from a parsed JSON value; null when it does not pass. Unknown keys are dropped. */
export function captureManifestOf(value: unknown): CaptureManifest | null {
  if (!isRecord(value) || value.schemaVersion !== CAPTURE_SCHEMA_VERSION) return null;
  const { captureId, createdAt, templateId, device, againstWall, bottomVisible, frames } = value;
  if (typeof captureId !== 'string' || !UUID.test(captureId)) return null;
  if (typeof createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(createdAt) || !Number.isFinite(Date.parse(createdAt))) return null;
  if (!oneOf(CAPTURE_TEMPLATES, templateId)) return null;
  if (!isRecord(device) || typeof device.model !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(device.model)) return null;
  const declared = nullable(value, 'declared', sizeOf);
  if (declared === undefined) return null;
  if (typeof againstWall !== 'boolean' || typeof bottomVisible !== 'boolean') return null;
  const materialHints = hintsOf(value.materialHints);
  const declaredUnseen = distinct(CAPTURE_SIDES, value.declaredUnseen);
  const notShot = distinct(PLANNED_TARGETS, value.notShot);
  if (!materialHints || !declaredUnseen || !notShot) return null;
  const box = nullable(value, 'box', boxOf);
  if (box === undefined) return null;
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > CAPTURE_MAX_FRAMES) return null;
  const parsed = frames.map(frameOf);
  if (parsed.some((frame) => frame === null)) return null;
  // §21.9, optional: absent stays absent; a present key must be one of the modes (null refused).
  if (has(value, 'captureMode') && !oneOf(CAPTURE_MODES, value.captureMode)) return null;
  // OC-12 §23 P1 follow-up 2, optional: a present key must be a unique list of sides (null refused), as the phone reads it.
  const droppedRequests = has(value, 'droppedRequests') ? distinct(CAPTURE_SIDES, value.droppedRequests) : undefined;
  if (droppedRequests === null) return null;
  return {
    schemaVersion: 2, captureId, createdAt, templateId, device: { model: device.model }, declared, againstWall, bottomVisible,
    materialHints, declaredUnseen, notShot, box, frames: parsed as CaptureFrame[],
    ...(has(value, 'captureMode') ? { captureMode: value.captureMode as CaptureMode } : {}),
    ...(droppedRequests ? { droppedRequests } : {}),
  };
}

// MARK: - Depth frames

/** The bytes of one stored file by its name (`000.depth`), or undefined when it was not uploaded. */
export type CaptureFileBytes = (file: string) => Uint8Array | undefined;

/**
 * One frame's depth as a `DepthFrame`. The depth keeps its own pose: `transform` is the depth's and the intrinsics are
 * in depth pixels, so `imageWidth`/`imageHeight` are the depth map's size (the scale in `backProject` is 1). Throws when
 * a file's length does not match its size.
 */
export function toDepthFrame(depth: CaptureDepth, depthBytes: Uint8Array, confidenceBytes: Uint8Array | null): DepthFrame {
  const count = depth.width * depth.height;
  if (depthBytes.byteLength !== count * 4) throw new Error(`${depth.file} has ${depthBytes.byteLength} bytes, not ${count * 4}`);
  if (confidenceBytes && confidenceBytes.byteLength !== count) throw new Error(`The confidence of ${depth.file} has ${confidenceBytes.byteLength} bytes, not ${count}`);
  const view = new DataView(depthBytes.buffer, depthBytes.byteOffset, depthBytes.byteLength);
  const values = new Float32Array(count);
  for (let i = 0; i < count; i++) values[i] = view.getFloat32(i * 4, true);
  return {
    depth: values,
    confidence: confidenceBytes ? new Uint8Array(confidenceBytes) : null,
    depthWidth: depth.width,
    depthHeight: depth.height,
    imageWidth: depth.width,
    imageHeight: depth.height,
    intrinsics: depth.intrinsics,
    transform: depth.transform,
  };
}

/**
 * Every frame with depth as a `DepthFrame`, in frame order. A frame without depth (`depth: null`) is skipped, and so is
 * one whose depth file is missing. A missing confidence file reads as no confidence. The frame's index is kept.
 */
export function captureDepthFrames(manifest: CaptureManifest, bytes: CaptureFileBytes): { index: number; frame: DepthFrame }[] {
  const out: { index: number; frame: DepthFrame }[] = [];
  for (const frame of manifest.frames) {
    if (!frame.depth) continue;
    const depth = bytes(frame.depth.file);
    if (!depth) continue;
    const confidence = frame.confidence ? bytes(frame.confidence.file) ?? null : null;
    out.push({ index: frame.index, frame: toDepthFrame(frame.depth, depth, confidence) });
  }
  return out;
}
