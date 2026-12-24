import { CanvasTexture, SRGBColorSpace, type Texture } from 'three';
import { type EditorProduct } from '../editor.api';
import { textureContext } from './textureCanvas';

const SIZE = 512;
const cache = new Map<string, Promise<Texture>>();

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous'; // required for WebGL; a missing CORS header simply falls back to the glyph card
    const done = (ok: boolean) => resolve(ok ? img : null);
    img.onload = () => done(true);
    img.onerror = () => done(false);
    window.setTimeout(() => done(img.complete && img.naturalWidth > 0), 6000);
    img.src = url;
  });
}

/** Generic silhouette for products without a photo, keyed by where the product sits. */
function drawGlyph(ctx: CanvasRenderingContext2D, anchor: EditorProduct['anchorType']) {
  ctx.save();
  ctx.strokeStyle = '#7d746a';
  ctx.fillStyle = '#d9d2c8';
  ctx.lineWidth = 14;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const r = (x: number, y: number, w: number, h: number, rad = 28) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, rad);
    ctx.fill();
    ctx.stroke();
  };
  if (anchor === 'WALL') {
    // Frame / mirror
    r(116, 96, 280, 300, 20);
    ctx.fillStyle = '#ece7df';
    r(160, 140, 192, 212, 12);
  } else if (anchor === 'CEILING') {
    // Pendant lamp
    ctx.beginPath();
    ctx.moveTo(256, 60);
    ctx.lineTo(256, 190);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(150, 330);
    ctx.lineTo(206, 190);
    ctx.lineTo(306, 190);
    ctx.lineTo(362, 330);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (anchor === 'SURFACE') {
    // Vase / small object
    ctx.beginPath();
    ctx.moveTo(206, 120);
    ctx.bezierCurveTo(170, 220, 170, 300, 216, 380);
    ctx.lineTo(296, 380);
    ctx.bezierCurveTo(342, 300, 342, 220, 306, 120);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    // Sofa: seat + backrest + arms
    r(96, 150, 320, 110, 24);
    r(136, 230, 240, 110, 18);
    r(76, 230, 70, 110, 18);
    r(366, 230, 70, 110, 18);
  }
  ctx.restore();
}

function draw(product: EditorProduct, image: HTMLImageElement | null): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = textureContext(canvas)!;
  ctx.fillStyle = '#ece7df';
  ctx.fillRect(0, 0, SIZE, SIZE);
  if (image) {
    // Cover-fit the photo.
    const scale = Math.max(SIZE / image.naturalWidth, SIZE / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    ctx.drawImage(image, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
  } else {
    drawGlyph(ctx, product.anchorType);
  }
  // Caption band with the product name so a generic box is still identifiable.
  const band = ctx.createLinearGradient(0, SIZE - 150, 0, SIZE);
  band.addColorStop(0, 'rgba(31,27,22,0)');
  band.addColorStop(1, 'rgba(31,27,22,0.78)');
  ctx.fillStyle = band;
  ctx.fillRect(0, SIZE - 150, SIZE, 150);
  ctx.fillStyle = '#f7f4ef';
  ctx.font = '600 30px Inter, system-ui, sans-serif';
  ctx.textBaseline = 'alphabetic';
  let name = product.name;
  while (name.length > 3 && ctx.measureText(name).width > SIZE - 56) name = name.slice(0, -2);
  if (name !== product.name) name = `${name.trimEnd()}…`;
  ctx.fillText(name, 28, SIZE - 42);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * FR-DSN-14 proxy imagery: products without a validated 3D model show their photo (or a generic
 * silhouette) on the sides of the placeholder box instead of a blank block. Cached per product and name (the caption).
 */
export function loadProxyTexture(product: EditorProduct): Promise<Texture> {
  const key = `${product.id}:${product.thumbnailUrl ?? ''}:${product.name}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = (product.thumbnailUrl ? loadImage(product.thumbnailUrl) : Promise.resolve(null)).then(
      (img) => draw(product, img),
    );
    cache.set(key, pending);
  }
  return pending;
}
