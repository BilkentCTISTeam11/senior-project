import { qrPath } from '../../components/ui/QrCode';

/** The printed image is at least this many pixels wide and high. */
export const QR_PNG_MIN_PX = 1000;

/**
 * The QR code as a PNG for print: the same drawing as on screen (quiet zone included, black on white), with a whole number of
 * pixels per module so no edge is blurred.
 */
export async function qrPng(value: string): Promise<Blob> {
  const { size, path } = qrPath(value);
  const scale = Math.ceil(QR_PNG_MIN_PX / size);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size * scale;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)/g)) context.fillRect(Number(x) * scale, Number(y) * scale, scale, scale);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No PNG'))), 'image/png'));
}
