/** Blob + anchor download; returns nothing, the browser decides where the file goes. */
export function downloadTextFile(name: string, content: string, mime: string): void {
  downloadBlob(name, new Blob([content], { type: mime }));
}

/** PRO-V1-4: a binary file (the PDF sheet), downloaded the same way. */
export function downloadBytesFile(name: string, content: Uint8Array, mime: string): void {
  downloadBlob(name, new Blob([content as Uint8Array<ArrayBuffer>], { type: mime }));
}

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Long enough for a slow browser to have started reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
