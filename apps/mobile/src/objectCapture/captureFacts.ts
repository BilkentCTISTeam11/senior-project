/**
 * OC-07 07e: what the phone shot, as the native module keeps it beside a capture (strings in its meta.json) and as the
 * model upload sends it (`captureFacts`, one JSON text field). The server parses the same closed shape strictly; a capture
 * without the facts (made before this build) sends nothing, which the server reads as "unknown", never as "complete".
 *
 * OC-11 rule 34(a) spike (docs/tasks/capture/OC-11-poses-spike.md): a build made with
 * `EXPO_PUBLIC_OBJECT_CAPTURE_POSES=1` asks the reconstruction for the camera pose of each kept evidence frame and sends
 * them as `schemaVersion: 2` (the v1 fields plus `framePoses`). Geometry only: numbers, never image content.
 */
export type CaptureFactsRecord = {
  captureFactsVersion?: string;
  captureUserCompletedScanPass?: string;
  captureShotsTaken?: string;
  captureScanPasses?: string;
  captureCompletedScanPasses?: string;
  /** The native `Evidence/poses.json` as text; only in a reconstruction result of a poses build. */
  framePoses?: string;
};
export type CaptureFactsV1 = {
  schemaVersion: 1;
  /** At least one scan pass of the capture was completed. */
  userCompletedScanPass: boolean;
  shotsTaken: number;
  /** Passes begun. */
  scanPasses: number;
  completedScanPasses: number;
};
/** OK: the reconstruction returned poses. FAILED: its poses request failed. MISSING: it ended without them. */
export type FramePosesStatus = 'OK' | 'FAILED' | 'MISSING';
export type FramePose = {
  /** The evidence slot (`Evidence/NN.jpg`, the `frames` file of the same index in the evidence upload). */
  frame: number;
  /** The capture image as stored (before its EXIF orientation) and that orientation. */
  image?: { width: number; height: number; orientation: number };
  /** The evidence JPEG as sent (upright, downscaled). */
  evidenceFrame?: { width: number; height: number };
  /** The reconstruction's estimate: translation, and rotation as a quaternion [x, y, z, w]. */
  pose?: { translation: number[]; rotation: number[] };
  /** [fx, fy, cx, cy] in the stored image's pixels. */
  intrinsics?: number[];
  intrinsicsSource?: 'pose' | 'capture';
  /** ARKit's camera transform the capture stored in the image, 16 numbers column-major (iOS 18+). */
  captureTransform?: number[];
  /** The capture's bounding box transform, 16 numbers column-major (iOS 18+). */
  captureBoundingBox?: number[];
};
export type CaptureFactsV2 = Omit<CaptureFactsV1, 'schemaVersion'> & {
  schemaVersion: 2;
  framePosesStatus: FramePosesStatus;
  framePoses: FramePose[];
};
export type CaptureFacts = CaptureFactsV1 | CaptureFactsV2;

/** The poses build flag (never `__DEV__`: the owner's own device build is a Debug build). Off unless set to `1`. */
export function posesBuildEnabled(): boolean {
  return process.env.EXPO_PUBLIC_OBJECT_CAPTURE_POSES === '1';
}

/** The limits the server enforces (apps/api/src/assets/capture-facts.ts); a set outside them is not sent. */
export const FRAME_POSES_MAX = 10;
const MAX_IMAGE_EDGE = 20_000;

const integer = (value: unknown, min: number, max: number): number | null => {
  if (typeof value !== 'string' || !/^\d{1,5}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= min && parsed <= max ? parsed : null;
};

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const numbers = (value: unknown, length: number, limit: number, positive = false): value is number[] =>
  Array.isArray(value) && value.length === length
  && value.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= limit && (!positive || n > 0));
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));

function framePoseOf(value: unknown): FramePose | null {
  if (!isObject(value) || !isInt(value.frame, 0, FRAME_POSES_MAX - 1)) return null;
  const pose: FramePose = { frame: value.frame };
  const { image, evidenceFrame, pose: estimate, intrinsics, intrinsicsSource, captureTransform, captureBoundingBox } = value;
  if (image !== undefined) {
    if (!isObject(image) || !only(image, ['width', 'height', 'orientation']) || !isInt(image.width, 1, MAX_IMAGE_EDGE)
      || !isInt(image.height, 1, MAX_IMAGE_EDGE) || !isInt(image.orientation, 1, 8)) return null;
    pose.image = { width: image.width, height: image.height, orientation: image.orientation };
  }
  if (evidenceFrame !== undefined) {
    if (!isObject(evidenceFrame) || !only(evidenceFrame, ['width', 'height']) || !isInt(evidenceFrame.width, 1, MAX_IMAGE_EDGE)
      || !isInt(evidenceFrame.height, 1, MAX_IMAGE_EDGE)) return null;
    pose.evidenceFrame = { width: evidenceFrame.width, height: evidenceFrame.height };
  }
  if (estimate !== undefined) {
    if (!isObject(estimate) || !only(estimate, ['translation', 'rotation']) || !numbers(estimate.translation, 3, 1_000)
      || !numbers(estimate.rotation, 4, 1.001)) return null;
    pose.pose = { translation: estimate.translation, rotation: estimate.rotation };
  }
  if (intrinsics !== undefined || intrinsicsSource !== undefined) {
    if (!numbers(intrinsics, 4, 100_000, true) || (intrinsicsSource !== 'pose' && intrinsicsSource !== 'capture')) return null;
    pose.intrinsics = intrinsics;
    pose.intrinsicsSource = intrinsicsSource;
  }
  if (captureTransform !== undefined) {
    if (!numbers(captureTransform, 16, 10_000)) return null;
    pose.captureTransform = captureTransform;
  }
  if (captureBoundingBox !== undefined) {
    if (!numbers(captureBoundingBox, 16, 10_000)) return null;
    pose.captureBoundingBox = captureBoundingBox;
  }
  return pose;
}

/**
 * The native poses file in the upload's shape, or undefined when it is absent or not consistent (then the upload stays v1:
 * a poses problem never costs the scan its facts). The file's `source` names stay on the phone.
 */
export function framePosesOf(text: string | undefined): { framePosesStatus: FramePosesStatus; framePoses: FramePose[] } | undefined {
  if (typeof text !== 'string' || text.length > 64 * 1024) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return undefined; }
  if (!isObject(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.frames) || parsed.frames.length > FRAME_POSES_MAX) return undefined;
  const status = parsed.posesStatus;
  if (status !== 'OK' && status !== 'FAILED' && status !== 'MISSING') return undefined;
  const framePoses: FramePose[] = [];
  for (const entry of parsed.frames) {
    const pose = framePoseOf(entry);
    if (!pose || framePoses.some((other) => other.frame === pose.frame)) return undefined;
    framePoses.push(pose);
  }
  return { framePosesStatus: status, framePoses };
}

/**
 * The facts of a reconstruction result or a stored capture's meta, or undefined when they are absent or not consistent.
 * `poses` (default: the build flag) adds the frame poses when the record carries a valid set.
 */
export function captureFactsOf(record: CaptureFactsRecord | null | undefined, options: { poses?: boolean } = {}): CaptureFacts | undefined {
  if (!record || record.captureFactsVersion !== '1') return undefined;
  const completed = record.captureUserCompletedScanPass;
  if (completed !== 'true' && completed !== 'false') return undefined;
  const shotsTaken = integer(record.captureShotsTaken, 0, 10_000);
  const scanPasses = integer(record.captureScanPasses, 1, 100);
  const completedScanPasses = integer(record.captureCompletedScanPasses, 0, 100);
  if (shotsTaken === null || scanPasses === null || completedScanPasses === null) return undefined;
  if (completedScanPasses > scanPasses || (completedScanPasses > 0) !== (completed === 'true')) return undefined;
  const facts = { userCompletedScanPass: completed === 'true', shotsTaken, scanPasses, completedScanPasses };
  const poses = (options.poses ?? posesBuildEnabled()) ? framePosesOf(record.framePoses) : undefined;
  return poses ? { schemaVersion: 2, ...facts, ...poses } : { schemaVersion: 1, ...facts };
}
