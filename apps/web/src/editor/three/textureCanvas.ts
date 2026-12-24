/**
 * The 2D context of a canvas that backs a texture. `willReadFrequently` keeps the canvas in main memory: one in GPU memory is emptied when the
 * browser's GPU process dies, and the texture that three uploads from it again (live view and render) is black until the page is reloaded.
 * It has to be the first `getContext` of the canvas; the browser ignores the options of a later one.
 */
export function textureContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d', { willReadFrequently: true });
}
