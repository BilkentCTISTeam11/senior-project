import { toCaptureKey, type CapturedObject } from '@keyif/scene-schema';
import type { PlanBlock, PlanEntity, PlanLayer, PlanPoint } from './planShell';

/** PRO-V2-11 §5: the layers and the light symbols of the ceiling plan. They are written for a ceiling plan only. */
export const PLAN_CEILING_LAYER = {
  outline: 'A-CLNG--E-',
  text: 'A-CLNG--T-',
  led: 'E-LITELDE-',
  light: 'E-LITE--E-',
} as const;
export const PLAN_CEILING_LAYERS: readonly PlanLayer[] = [
  { name: PLAN_CEILING_LAYER.outline, color: 5, lineweight: 25 },
  { name: PLAN_CEILING_LAYER.text, color: 7, lineweight: 13 },
  { name: PLAN_CEILING_LAYER.led, color: 1, lineweight: 25 },
  { name: PLAN_CEILING_LAYER.light, color: 30, lineweight: 18 },
];

/** The legend, in mm at 1/50 from its left edge: the middle of the symbol, the text, the quantity. */
export const PLAN_SYMBOL_LEGEND = { title: 'TAVAN LEJANDI', header: ['Sembol', 'Açıklama', 'Miktar'], columns: [300, 850, 4300], pitch: 250 } as const;

export type CeilingSymbol = 'AVIZE' | 'SARKIT' | 'PLAFONYER' | 'SPOT' | 'RAYSPOT' | 'VANTILATOR' | 'LED' | 'PANEL' | 'LINEER' | 'AYDINLATMA' | 'URUN' | 'BILINMEYEN';

// ----- symbols in a 1 × 1 square around the origin, scaled to the product's size --------------------------------------------

const B = '0';
const line = (...points: PlanPoint[]): PlanEntity => ({ kind: 'polyline', layer: B, points, closed: false });
const ring = (...points: PlanPoint[]): PlanEntity => ({ kind: 'polyline', layer: B, points, closed: true });
const rect = (x: number, y: number): PlanEntity => ring([-x, -y], [x, -y], [x, y], [-x, y]);
/** A circle as a polygon: an arc cannot be stretched to a product that is not square. */
const circle = (r: number, cx = 0): PlanEntity =>
  ring(...Array.from({ length: 24 }, (_, i): PlanPoint => [cx + r * Math.cos((i * Math.PI) / 12), r * Math.sin((i * Math.PI) / 12)]));
const ray = (turn: number, from: number, to: number): PlanEntity => line([from * Math.cos(turn), from * Math.sin(turn)], [to * Math.cos(turn), to * Math.sin(turn)]);
const rays = (n: number, from: number, to: number, start = 0): PlanEntity[] => Array.from({ length: n }, (_, i) => ray(start + (i * 2 * Math.PI) / n, from, to));

interface SymbolDef { block: string; name: string; entities: PlanEntity[]; /** Its size in the legend, mm on paper. */ size: [number, number] }
const square: [number, number] = [4, 4], long: [number, number] = [9, 2.5];
export const CEILING_SYMBOLS: Readonly<Record<CeilingSymbol, SymbolDef>> = {
  AVIZE: { block: 'TAVAN_AVIZE', name: 'Avize', entities: [circle(0.5), circle(0.15), ...rays(8, 0.15, 0.5)], size: square },
  SARKIT: { block: 'TAVAN_SARKIT', name: 'Sarkıt', entities: [circle(0.5), ...rays(4, 0, 0.5, Math.PI / 4)], size: square },
  PLAFONYER: { block: 'TAVAN_PLAFONYER', name: 'Plafonyer', entities: [circle(0.5), circle(0.35)], size: square },
  SPOT: { block: 'TAVAN_SPOT', name: 'Spot', entities: [circle(0.5), ...rays(4, 0, 0.5)], size: square },
  RAYSPOT: { block: 'TAVAN_RAYSPOT', name: 'Ray spot', entities: [rect(0.5, 0.5), ...[-0.3, 0, 0.3].map((x) => ring([x - 0.1, 0], [x, -0.5], [x + 0.1, 0], [x, 0.5]))], size: long },
  VANTILATOR: { block: 'TAVAN_VANTILATOR', name: 'Tavan vantilatörü', entities: [circle(0.12), ...[0, 1, 2, 3].map((i) => {
    const c = Math.cos((i * Math.PI) / 2), s = Math.sin((i * Math.PI) / 2);
    return ring(...([[0.12, -0.05], [0.5, -0.1], [0.5, 0.1], [0.12, 0.05]] as const).map(([x, y]): PlanPoint => [x * c - y * s, x * s + y * c]));
  })], size: square },
  LED: { block: 'TAVAN_LED', name: 'LED şerit', entities: [rect(0.5, 0.5), line([-0.5, 0], [0.5, 0])], size: long },
  PANEL: { block: 'TAVAN_PANEL', name: 'Panel', entities: [rect(0.5, 0.5), rect(0.35, 0.35)], size: square },
  LINEER: { block: 'TAVAN_LINEER', name: 'Lineer armatür', entities: [rect(0.5, 0.5), line([-0.4, -0.5], [-0.4, 0.5]), line([0.4, -0.5], [0.4, 0.5])], size: long },
  AYDINLATMA: { block: 'TAVAN_AYDINLATMA', name: 'Aydınlatma (tür belirsiz)', entities: [circle(0.5), line([-0.5, 0], [0.5, 0])], size: square },
  // Two rows of the legend with one outline: what is known not to be a light, and what nobody has said anything about.
  URUN: { block: 'TAVAN_URUN', name: 'Tavan ürünü (aydınlatma değil)', entities: [rect(0.5, 0.5)], size: square },
  BILINMEYEN: { block: 'TAVAN_URUN', name: 'Tavan ürünü (tür belirsiz)', entities: [rect(0.5, 0.5)], size: square },
};

/**
 * In a DXF at 1/50 a dash of 1 mm and a gap of 0.5 mm on paper, so that a spot at its smallest size (2.5 mm) still shows them. The sides of a
 * circle are much shorter than a dash: the pattern has to run through the corners, or the lamp looks solid.
 */
const EXISTING_PATTERN = 0.25;

/** The block of a symbol; a scanned light, which exists already, has the same one dashed. */
export function symbolBlock(symbol: CeilingSymbol, existing: boolean): PlanBlock {
  const { block, entities } = CEILING_SYMBOLS[symbol];
  return existing ? { name: `${block}_M`, entities: entities.map((e) => ({ ...e, dashed: true, patternScale: EXISTING_PATTERN }) as PlanEntity) } : { name: block, entities };
}

// ----- which symbol -----------------------------------------------------------------------------------------------------------

const BY_CATEGORY: Readonly<Record<string, CeilingSymbol>> = { spot: 'SPOT', 'ray-spot': 'RAYSPOT', plafonyer: 'PLAFONYER', 'tavan-vantilatoru': 'VANTILATOR', 'led-serit': 'LED' };
const BY_FIXTURE: Readonly<Record<string, CeilingSymbol>> = { CHANDELIER: 'AVIZE', PENDANT: 'SARKIT', PANEL: 'PANEL', LINEAR: 'LINEER', SPOT: 'SPOT', LED_STRIP: 'LED' };

/** By category first, then by fixture type. A product without a category is off-platform: nothing says that it is a light. */
export function symbolOfProduct(product: { fixtureType: string; categorySlug: string | null } | undefined): CeilingSymbol {
  if (!product || product.categorySlug === null) return 'BILINMEYEN';
  return BY_CATEGORY[product.categorySlug] ?? BY_FIXTURE[product.fixtureType] ?? (product.fixtureType === 'NONE' ? 'URUN' : 'AYDINLATMA');
}

const BY_CAPTURE: Readonly<Record<string, CeilingSymbol>> = {
  'lighting.chandelier': 'AVIZE', 'lighting.pendant': 'SARKIT', 'lighting.ceiling': 'PLAFONYER', 'lighting.spotlight': 'SPOT', 'lighting.track': 'RAYSPOT', 'lighting.led_strip': 'LED',
};
/** The symbol of a scanned object; null when it is not a light. */
export function symbolOfCaptured(object: Pick<CapturedObject, 'category' | 'rawCategory'>): CeilingSymbol | null {
  const key = toCaptureKey(object.category, undefined, object.rawCategory);
  return key === 'lighting' || key.startsWith('lighting.') ? BY_CAPTURE[key] ?? 'AYDINLATMA' : null;
}
