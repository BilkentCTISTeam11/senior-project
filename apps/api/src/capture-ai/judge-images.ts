import { AI_CAPTURE_IMAGE_DATA_CHARS } from '../ai/ai.types';
import { JUDGE_VIEWS, type JudgeView } from './codes';

/**
 * OC-08: which images one judge call carries. A pure function of what the judgement's row already knows (the kind of
 * asset, the size of each evidence frame, which render sets exist) and, once the renders were read, of their sizes, so the
 * choice is the same on every attempt over the same inputs.
 *
 * The limits of a `capture-judge` call (`ai.client.ts`): at most 20 images and 48 blocks in the message, and at most 12 MiB
 * of base64 image data in it. The runner calls this twice: first without `renderBytes` (which renders to read, and whether any
 * frame is usable at all), then with the sizes of the renders it read, so the frames fill only what the renders leave of the
 * 12 MiB.
 */
export const JUDGE_MAX_IMAGES = 20;
export const JUDGE_MAX_BLOCKS = 48;
/** A root is judged alone: all of its frames (a set holds at most 12) and its six renders. */
export const JUDGE_ROOT_FRAMES = 12;
/** A repair child brings twelve renders (before and after), which leaves room for eight frames. */
export const JUDGE_CHILD_FRAMES = 8;
/** The chosen frames together weigh at most this much; evenly spaced frames are left out until they do. */
export const JUDGE_FRAME_BYTES = 8_000_000;

export type JudgeKind = 'ROOT' | 'CHILD';
export type JudgeRenderPhase = 'before' | 'after';

export interface JudgeImagesInput {
  kind: JudgeKind;
  /** The evidence set's frames: their index in the set and their size in bytes. */
  frames: readonly { index: number; bytes: number }[];
  /** Which render manifests exist. A manifest always holds the six views. A root's `after` is never sent. */
  renders: { before: boolean; after: boolean };
  /**
   * The byte sizes of the renders as read, one per entry of the plan's `renders` (any order: only their sum is used). Without
   * it the frames are bounded by the 8 MB allowance alone.
   */
  renderBytes?: readonly number[];
}

/** The length of the base64 text of `bytes` bytes (as `Buffer.toString('base64')` writes it, with padding). */
export const base64Chars = (bytes: number): number => 4 * Math.ceil(bytes / 3);

export interface JudgeImagePlan {
  /** The indexes of the frames to send, ascending. */
  frames: number[];
  /** The total size of those frames. */
  frameBytes: number;
  /** The renders to send, in the order they are sent: the six `before` views, then for a child the six `after` views. */
  renders: { phase: JudgeRenderPhase; view: JudgeView }[];
  /** Frames and renders together; never above 20. */
  images: number;
  /** One text label per image and the task block; never above 48. */
  blocks: number;
}

/** `count` items of `items`, evenly spaced, the first and the last among them when there are two or more. */
function spaced<T>(items: readonly T[], count: number): T[] {
  if (count <= 0) return [];
  if (count >= items.length) return [...items];
  if (count === 1) return [items[(items.length - 1) >> 1]!];
  return Array.from({ length: count }, (_, i) => items[Math.round((i * (items.length - 1)) / (count - 1))]!);
}

export function pickJudgeImages(input: JudgeImagesInput): JudgeImagePlan {
  const phases: JudgeRenderPhase[] = [
    ...(input.renders.before ? (['before'] as const) : []),
    ...(input.kind === 'CHILD' && input.renders.after ? (['after'] as const) : []),
  ];
  const renders = phases.flatMap((phase) => JUDGE_VIEWS.map((view) => ({ phase, view })));

  // One entry per index, in index order. A frame whose size is not a usable number can never be weighed, so it is
  // left out, as is one that alone is heavier than the whole allowance.
  const byIndex = new Map<number, number>();
  for (const frame of input.frames) {
    if (!Number.isInteger(frame.index) || frame.index < 0 || byIndex.has(frame.index)) continue;
    if (!Number.isFinite(frame.bytes) || frame.bytes < 0 || frame.bytes > JUDGE_FRAME_BYTES) continue;
    byIndex.set(frame.index, frame.bytes);
  }
  const usable = [...byIndex].map(([index, bytes]) => ({ index, bytes })).sort((a, b) => a.index - b.index);

  const most = Math.min(input.kind === 'ROOT' ? JUDGE_ROOT_FRAMES : JUDGE_CHILD_FRAMES, JUDGE_MAX_IMAGES - renders.length);
  const weight = (frames: readonly { bytes: number }[]) => frames.reduce((sum, frame) => sum + frame.bytes, 0);
  // The base64 the frames may take: what the renders read leave of the client's 12 MiB (unbounded before they are read).
  const renderChars = (input.renderBytes ?? []).reduce((sum, bytes) => sum + base64Chars(Math.max(0, bytes)), 0);
  const frameChars = input.renderBytes ? AI_CAPTURE_IMAGE_DATA_CHARS - renderChars : Number.POSITIVE_INFINITY;
  const chars = (frames: readonly { bytes: number }[]) => frames.reduce((sum, frame) => sum + base64Chars(frame.bytes), 0);
  const fits = (frames: readonly { bytes: number }[]) => weight(frames) <= JUDGE_FRAME_BYTES && chars(frames) <= frameChars;
  // Fewer and fewer frames, each time spread evenly over the whole set again, until they fit.
  let chosen = spaced(usable, Math.min(most, usable.length));
  while (chosen.length > 0 && !fits(chosen)) chosen = spaced(usable, chosen.length - 1);

  const images = chosen.length + renders.length;
  return { frames: chosen.map((frame) => frame.index), frameBytes: weight(chosen), renders, images, blocks: images * 2 + 1 };
}
