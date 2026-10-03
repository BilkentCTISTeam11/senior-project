/**
 * Multer hands over the file name decoded as latin1 even though browsers send it as UTF-8, so "vergi_levhası.pdf"
 * arrives garbled. Undo that only when the name looks like such a mis-decoded UTF-8 string: every character fits in
 * one byte and the bytes form valid UTF-8. A name that is already correct is returned unchanged.
 */
export function uploadFileName(name: string): string {
  if (!/[\u0080-\u00ff]/.test(name) || /[^\u0000-\u00ff]/.test(name)) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? name : decoded;
}
