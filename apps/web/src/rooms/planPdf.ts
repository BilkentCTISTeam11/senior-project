import { PLAN_FONT_CAP_RATIO, type PlanSheet } from '@keyif/scene-engine';
import type { RGB } from 'pdf-lib';
import fontUrl from '../assets/fonts/LiberationSans-Regular.ttf?url';

/**
 * PRO-V1-4: writes the paper-space `PlanSheet`s (one per level) as one vector PDF, one page each. The sheet model is the one the SVG renderer
 * (`planSheetToSvg`) draws, primitive for primitive and in the same order; nothing is rasterised.
 *
 * pdf-lib (MIT) and fontkit (MIT) are imported here only, and this module is itself imported on demand (the PDF click), so neither they nor
 * the font reach the main bundle. Text uses an embedded subset of Liberation Sans (OFL; Arial-metric, like the DXF's text style and the
 * legend clipping), because pdf-lib's standard fonts are WinAnsi and have no ğ, ş, ı, İ, Ğ or Ş.
 */

/** PDF points per paper millimetre. */
export const PT_PER_MM = 72 / 25.4;

export interface PlanPdfMeta {
  title: string;
  /** `Date` of the export; also the PDF's creation date. */
  date: Date;
}

/** Fetches the bundled font file (hashed asset URL); only called when a PDF is exported. */
export async function loadPlanFont(): Promise<Uint8Array> {
  const response = await fetch(fontUrl);
  if (!response.ok) throw new Error(`font ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** One PDF of the sheets, in order. `fontBytes` is a TrueType file (Liberation Sans Regular). */
export async function planSheetsToPdf(sheets: readonly PlanSheet[], fontBytes: Uint8Array, meta: PlanPdfMeta): Promise<Uint8Array> {
  const [{ PDFDocument, PrintScaling, degrees, rgb }, fontkitModule] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')]);
  const fontkit = (fontkitModule as { default?: unknown }).default ?? fontkitModule;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit as Parameters<typeof doc.registerFontkit>[0]);
  const font = await doc.embedFont(fontBytes, { subset: true });
  doc.setTitle(meta.title);
  doc.setCreator('Renoda');
  doc.setProducer('Renoda');
  doc.setCreationDate(meta.date);
  doc.setModificationDate(meta.date);
  // Asks the viewer to print at 100 %. Browser viewers ignore it; the scale bar and the print note on the sheet are the real safeguard.
  doc.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
  const black = rgb(0, 0, 0);

  for (const sheet of sheets) {
    const pageHeight = sheet.height * PT_PER_MM;
    const page = doc.addPage([sheet.width * PT_PER_MM, pageHeight]);
    for (const item of sheet.items) {
      if (item.kind === 'path') {
        // `drawSvgPath` translates to (x, y) and scales by (scale, -scale), so the sheet's y-down millimetres map to y-up points. The
        // line width and dash are set after that scale: they are given in millimetres. An explicit width is required, because pdf-lib
        // writes no `w` operator for a width of 0 and the PDF default (1 unit) would then be 1 mm.
        page.drawSvgPath(item.d, {
          x: 0,
          y: pageHeight,
          scale: PT_PER_MM,
          ...(item.fill ? { color: hexColor(item.fill, rgb) } : {}),
          ...(item.stroke
            ? { borderColor: black, borderWidth: item.stroke.width, ...(item.stroke.dash ? { borderDashArray: item.stroke.dash } : {}) }
            : {}),
        });
      } else {
        const size = (item.size / PLAN_FONT_CAP_RATIO) * PT_PER_MM;
        const angle = -(item.rotation ?? 0); // y-down radians to the PDF's y-up frame
        const shift = item.anchor === 'middle' ? font.widthOfTextAtSize(item.text, size) / 2 : 0;
        const x = item.at[0] * PT_PER_MM - Math.cos(angle) * shift;
        const y = pageHeight - item.at[1] * PT_PER_MM - Math.sin(angle) * shift;
        page.drawText(item.text, { x, y, size, font, color: black, ...(angle ? { rotate: degrees((angle * 180) / Math.PI) } : {}) });
      }
    }
  }
  return doc.save();
}

/** `#rrggbb` → pdf-lib colour. */
function hexColor(hex: string, rgb: (r: number, g: number, b: number) => RGB): RGB {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return rgb(0, 0, 0);
  return rgb(parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255);
}
