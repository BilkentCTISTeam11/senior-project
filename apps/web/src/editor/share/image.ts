import { sendImageToHost } from './hostImage';

export function imageFilename(name: string, date = new Date(), type = 'image/png'): string {
  const slug =
    name
      .replace(/ı/g, 'i')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 80)
      .replace(/^-|-$/g, '') || 'design';
  return `${slug}-${date.toISOString().slice(0, 10)}.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
}

export function captureSize(width: number, height: number) {
  const scale = Math.min(1, 2048 / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

type Capture = () => Promise<Blob>;
let currentCapture: Capture | null = null;
export function registerCapture(capture: Capture) {
  currentCapture = capture;
  return () => {
    if (currentCapture === capture) currentCapture = null;
  };
}
export function captureImage(): Promise<Blob> {
  return currentCapture ? currentCapture() : Promise.reject(new Error('CANVAS_UNAVAILABLE'));
}

/** `download: true` (LV-8i "Kaydet") skips the share sheet and saves a file; inside the app the host gets the picture either way. */
export async function deliverImage(blob: Blob, title: string, options: { download?: boolean } = {}) {
  const type = blob.type === 'image/jpeg' ? blob.type : 'image/png';
  const filename = imageFilename(title, undefined, type);
  // Inside the app's WebView neither the share sheet nor a download works: the app does it (GENEL-09). The Expo web build's iframe is a browser.
  if (window.ReactNativeWebView) return sendImageToHost(blob, filename);
  const file = new File([blob], filename, { type });
  if (!options.download && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
