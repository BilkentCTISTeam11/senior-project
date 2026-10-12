/** Verification and appeal documents: at most 5 MB each (the database checks the same limit). */
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

/** Only PDF, JPEG and PNG are accepted; the content (magic bytes) is checked, not the file name. */
export function sniffDocument(buffer: Buffer): { contentType: string; ext: string } | null {
  if (buffer.subarray(0, 4).toString('latin1') === '%PDF') return { contentType: 'application/pdf', ext: 'pdf' };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { contentType: 'image/jpeg', ext: 'jpg' };
  if (buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return { contentType: 'image/png', ext: 'png' };
  return null;
}
