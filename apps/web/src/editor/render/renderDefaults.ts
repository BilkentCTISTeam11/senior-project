import { isEmbedded } from '../../embed/host';
import { checkRenderCapability, getGpu, isPhoneLike } from './gpuCapability';
import type { FrameLoopControl, RenderDeps, RenderPicture } from './renderSession';

/**
 * LV-8i-1c: the real dependencies of a render session. This is the ONE place that names the lazy tracer chunk: `import('./renderTracer')`.
 * Nothing imports this module except the render view (itself a lazy chunk behind the VITE_RENDER gate).
 */
export function encodePngFromCanvas(picture: RenderPicture): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = picture.width;
  canvas.height = picture.height;
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('CAPTURE_FAILED'));
  context.putImageData(new ImageData(picture.data as Uint8ClampedArray<ArrayBuffer>, picture.width, picture.height), 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('CAPTURE_FAILED'))), 'image/png'));
}

/** The long side of the small picture in the list of a batch. */
const PREVIEW_SIDE = 240;
const mainMemoryCanvas = (width: number, height: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // Kept in main memory: a canvas on the GPU is emptied when the GPU is lost.
  return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
};

/** PRO-V1-7b: the finished picture as it is stored in the project (JPEG, quality 0.95), and a small one for the list. */
export async function encodeJpegFromCanvas(picture: RenderPicture): Promise<{ jpeg: Blob; preview: HTMLCanvasElement }> {
  const full = mainMemoryCanvas(picture.width, picture.height);
  const scale = Math.min(1, PREVIEW_SIDE / Math.max(picture.width, picture.height));
  const small = mainMemoryCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
  if (!full.context || !small.context) throw new Error('CAPTURE_FAILED');
  full.context.putImageData(new ImageData(picture.data as Uint8ClampedArray<ArrayBuffer>, picture.width, picture.height), 0, 0);
  small.context.drawImage(full.canvas, 0, 0, small.canvas.width, small.canvas.height);
  const jpeg = await new Promise<Blob | null>((resolve) => full.canvas.toBlob(resolve, 'image/jpeg', 0.95));
  if (!jpeg) throw new Error('CAPTURE_FAILED');
  return { jpeg, preview: small.canvas };
}

const matches = (query: string): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
export const currentPhoneLike = (): boolean =>
  isPhoneLike({
    coarse: matches('(pointer: coarse)'),
    anyFine: matches('(any-pointer: fine)'),
    shortSide: typeof screen === 'undefined' ? Number.POSITIVE_INFINITY : Math.min(screen.width, screen.height),
  });
export const defaultCapability = () => checkRenderCapability({ touch: currentPhoneLike(), embedded: isEmbedded(), gpu: getGpu() });

/** S7-03 (Işık-3): lazy door to `openBakeTracer` inside the single `renderTracer` chunk. */
export const loadBakeTracer = () => import('./renderTracer').then((m) => m.openBakeTracer);

export function defaultRenderDeps(frameLoop: FrameLoopControl): RenderDeps {
  return {
    loadTracer: () => import('./renderTracer'),
    frameLoop,
    capability: defaultCapability,
    encodePng: encodePngFromCanvas,
    now: () => performance.now(),
    isHidden: () => typeof document !== 'undefined' && document.hidden,
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    yieldTick: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
  };
}
