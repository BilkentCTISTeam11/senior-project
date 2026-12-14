# PRO-V1-4: PDF sheet (scale, title block, basic dimensions, furniture plan)

ClickUp: [v1-4. PDF pafta](https://app.clickup.com/t/z8tj1j61x8), parent "İç mimar Pro paketi" (z8tj1j61x2). Branch
`feat/pro-v1-4-pdf-sheet`, from `main` 35ef26eb (v1-3 merged).

Status: implemented and independently reviewed (architect review of the spec, code review of the diff), **not reviewed by the team**.
D1, D6, D7 and R1 await the owner's sign-off. The physical A3 print check is the owner's step.

## 1. Goal and acceptance (from ClickUp)

The goal is a deliverable, scaled, vector PDF.

- PlanDrawing → SVG → vector PDF (not raster), on A3 or A4 paper, at 1/50 or 1/100.
- Title block (antet): project, client, sheet name, scale, date, drawn by, revision number.
- Dimensions: room interior sizes and wall lengths. A dimension entity is added to `PlanDrawing` and is also written to the DXF.
- Line weight hierarchy: cut walls thick, furniture thin.
- Two sheets: the survey/construction plan (rölöve) and the furniture plan.
- The PDF library must not be GPL or AGPL.
- **Acceptance:** printed on A3, a 1/50 sheet measures correctly with a ruler.

## 2. Decisions (owner has not confirmed; each is cheap to change)

| #   | Decision | Why |
| --- | -------- | --- |
| D1  | **One paper-space sheet model, two renderers.** The engine builds a `PlanSheet` (paper mm, y down) from a `PlanDrawing` plus the sheet options. `planSheetToSvg(sheet)` is pure, in the engine, and returns an SVG string. The web writes the PDF from the **same `PlanSheet`** with pdf-lib: paths, fills and embedded-font text, so the result is vector. The SVG and the PDF draw the same primitives in the same order. The engine has a test that both renderers use every primitive exactly once. | This keeps the ClickUp pipeline's intent (vector, and SVG as the renderer-neutral output) without an SVG parser in the PDF step. svg2pdf.js + jsPDF would add two libraries plus a second font path, and its SVG coverage (dash, text anchor, embedded fonts) has its own gaps. pdf-lib 1.17.1 (MIT) is **already** a web dependency. |
| D2  | PDF library: `pdf-lib` 1.17.1 (MIT, already present) plus a new dependency `@pdf-lib/fontkit` 1.1.1 (MIT), used for TTF embedding with subsetting. Font: **Liberation Sans Regular 2.1** (SIL OFL 1.1), shipped as a web asset with its licence file. It is Arial-metric, so it matches `planTextMetrics` (the legend clipping) and the DXF's arial.ttf. The PDF module, fontkit and the font load **only on the PDF click** (dynamic import), so the main bundle does not grow. | pdf-lib's standard fonts are WinAnsi, which has no ğ, ş, ı, İ, Ğ or Ş. No GPL or AGPL code. OFL allows bundling and embedding. |
| D3  | **Scale is never faked.** The sheet places the drawing at exactly 1:scale (model mm / scale = paper mm). If the drawing, with its legend and notes, does not fit the drawable area at the chosen paper and scale, the download is refused with "Bu ölçekte sığmıyor: 1/100 ya da A3 seçin" and nothing is shrunk. Orientation is landscape unless only portrait fits. | This is the acceptance criterion. A "fit to page" PDF would print the wrong scale. |
| D4  | **Print scaling.** The PDF sets `ViewerPreferences /PrintScaling /None`. The sheet carries a **graphic scale bar** (0–5 m at 1/50, 0–10 m at 1/100, with 1 m ticks) and a note "Ölçek yalnızca %100 / gerçek boyut baskıda doğrudur." | Browsers default to "fit". The scale bar lets the sheet be checked with a ruler even if it was printed shrunk. |
| D5  | **Annotation scale.** `homePlanDrawing(..., { annotationScale })` takes `1` (default, 1/50: unchanged DXF) or `2` (1/100). Every annotation size is multiplied by it: text heights, label line pitch, door/window text offsets, legend columns and position, level-mark insert scale, note block position and dimension offsets. Real geometry (walls, doors, arcs, furniture outlines) is unchanged. Plotted text is then 2.5 mm / 3.5 mm at both scales. | At 1/100 with 1/50 text heights the plotted text would be 1.25 mm, which is unreadable. Scaling the text in the renderer would make labels and legend rows overlap. |
| D6  | **Dimensions are interior faces only.** For each drawn room, every polygon edge of 0.30 m or more gets a dimension on its own inside, 250 mm × annotationScale from the face. An edge is skipped when the same room already has a dimensioned edge parallel to it (±1°) whose length is within ±5 mm, so a rectangle gets 2 dimensions and an L-shape 4–6. The text is integer centimetres ("345"), centred above the dimension line, read from the bottom or the right. Ticks are 45° architectural slashes. There are **no exterior or overall dimensions**. | The survey measures interior faces. The outer face is an estimate (`PLAN_EXPORT_OUTER_WALL_NOTE`), so an exterior dimension would print false precision. The room's interior faces are its wall lengths. |
| D7  | New entity kind `{ kind: 'dimension'; layer; a; b; offset; text; height }` (measured points `a`, `b`; dimension line offset perpendicular) on its own ISO 13567 layer `A-DIMS--T-` (colour 7, lineweight 13). The DXF writes it **exploded**: two extension lines, the dimension line, two tick LINEs and a TEXT on that layer, not an AcDbDimension. | A real DIMENSION entity needs a DIMSTYLE table record and an anonymous `*D` block that AutoCAD and other CAD programs regenerate differently; that is risk without a test reader here. An editable DIMENSION entity is a later step. |
| D8  | **Line weights.** Plotted width = the layer's DXF lineweight / 100 mm, minimum 0.13 mm, all black. Cut walls stay 0.50 mm with a solid poché fill (wall and column hatch filled at 45 % grey). Furniture outline changes **0.25 → 0.18 mm** (DXF too). Room outline stays 0.25, dimensions and text 0.13. Dashed entities use a 2 mm / 1 mm paper pattern. | "Cut walls thick, furniture thin." This is the only DXF change besides the new dimensions. |
| D9  | **Paper and frame.** ISO 216 A3 (420 × 297) and A4 (297 × 210). ISO 5457 frame: 20 mm left (binding) and 10 mm on the other sides, 0.7 mm frame line. Title block at the bottom right, 180 mm wide (ISO 7200 width), 45 mm high. The drawing area is the frame minus the title-block strip height. | Standard sheet that is familiar to the user. |
| D10 | **Title block fields.** Proje, Müşteri, Pafta adı, Ölçek, Tarih, Çizen, Revizyon, Pafta no ("2/3"), and "Renoda" in small type. The dialog **prefills and lets the user edit** Proje (design set name, or home name from the home page), Müşteri (the linked project's client name from `GET /projects/:id` when the home has a project, else empty), Çizen (office name from the professional profile when present, else the user's name) and Revizyon (default "0"). Nothing is persisted. Each field is limited to 60 characters and clipped by drawn width in its cell. Pafta adı = "Rölöve planı – <level>" or "Mobilya planı – <level>". Tarih = today, dd.mm.yyyy. | The data model has no single source for client and drawer on a design. Editable prefill is correct for a professional deliverable, and persisting it is a later decision. |
| D11 | **Sheets.** From the home page the dialog offers DXF (unchanged) and **PDF: rölöve**. From a home design the dialog offers DXF and **PDF: mobilya planı**, plus "PDF: rölöve" (the same set without furniture). One PDF per download, **one page per chosen level**, file `<home>-rolove-pafta.pdf` / `<home>-mobilya-pafta.pdf` (folded like the DXF names). | Two sheet kinds as asked. A multi-page PDF beats N downloads. |
| D12 | Not gated by `proTools`, the same as the DXF export (owner's own data). The existing acknowledgement ("not an official document") also gates the PDF. The sheet carries `PLAN_EXPORT_NOTICE` in its notes, as the DXF does. | Consistency with v1-3 D7. |

## 3. Engine (`packages/scene-engine`)

- `planDrawing.ts`:
  - `PlanDrawingOptions.annotationScale?: 1 | 2`.
  - Add the dimension entity and the layer `PLAN_LAYER.dimension = 'A-DIMS--T-'`.
  - Add `roomDimensions(rooms, k)`.
  - Every annotation size goes through `k`.
- `planDxf.ts`: write `dimension` as exploded LINEs plus TEXT.
- `planFurniture.ts`:
  - Outline lineweight becomes 18.
  - Legend column positions are multiplied by the text-height ratio. The legend already takes `textHeight`; the columns scale from it.
- `planSheet.ts` (new):
  - `PAPER`, `planSheet(drawing, { paper, scale, fields, pageNo, pageCount })` returns `{ ok: true, sheet } | { ok: false, reason: 'doesNotFit', need: {w,h}, have: {w,h} }`.
  - `PlanSheet = { width, height, items: SheetItem[] }`, where a `SheetItem` is one of:
    - `path`: an SVG path `d` in paper mm, with stroke width, dash and fill.
    - `text`: at, size as cap height in mm, anchor, rotation, text.
  - Inserts are expanded with their transform. Arcs become SVG `A` commands.
- `planSheetSvg.ts` (new): `planSheetToSvg(sheet)` returns a string with `width="420mm" height="297mm" viewBox="0 0 420 297"`. Text uses `font-family="Liberation Sans, Arial"` and `font-size = cap height / PLAN_FONT_CAP_HEIGHT_RATIO`.

## 4. Web (`apps/web`)

- `rooms/planPdf.ts`: dynamic import of pdf-lib, fontkit and `/fonts/LiberationSans-Regular.ttf`. It does the following:
  - Converts mm to pt.
  - Draws each `path` with `drawSvgPath` and each `text` with the embedded subset font (text size from cap height).
  - Sets the metadata (title, creator "Renoda") and PrintScaling None.
- `PlanExportDialog`:
  - Adds a format choice (DXF / PDF), and for PDF the sheet kind, paper (A3/A4), scale (1/50, 1/100) and the four editable title fields.
  - Shows the fit error.
  - Adds i18n keys in tr and en.
- Licence: add `public/fonts/LICENSE-LiberationSans.txt` (OFL text) and a line in the third-party notice, if the repo has one.

## 5. Tests and evidence

- Engine (vitest):
  - Dimension rules: rectangle → 2 dims; L-shape; edges under 0.30 m skipped; text in cm.
  - Dimension DXF output (ezdxf reads it in the existing checker).
  - With `annotationScale` 2, text heights double and walls are unchanged.
  - Sheet: A3 1/50, a 4000 mm room edge becomes an 80.00 mm path. The scale bar's 1 m tick spacing is 20.00 mm at 1/50 and 10.00 mm at 1/100.
  - Fit refusal.
  - Title block clipping.
  - SVG has the page size attributes.
- Web (vitest + RTL): the dialog's PDF path (pdf writer mocked) and the fit error. The `planPdf` unit test loads pdf-lib for real:
  - The page size is 1190.55 × 841.89 pt.
  - The text is embedded, not rasterised.
  - Turkish glyphs embed without throwing.
- **Ruler proxy (local):** render the generated PDF with `pdftoppm -r 300` and measure the scale bar and a known room edge in pixels: 80 mm = 944.9 px at 300 dpi, ±1 px.
- The physical A3 print check remains the owner's step, and the report will say so.
- lint, typecheck, unit (all), API e2e (unchanged API, run for safety), web e2e for plan export if it exists. Mirror CI: four jobs.

## 6. Out of scope

- An editable DIMENSION entity.
- Exterior and overall dimensions.
- Persisting title-block fields or revision history.
- A ceiling plan (v2-11) and a demolition plan (v2-26).
- Page tiling of a drawing that does not fit.
- A PDF on mobile.

## 7. Architect review (2026-12-14) and revisions

An independent architect sub-agent reviewed this spec against the code. Where they conflict, the revisions below override sections 2–5.

| #  | Finding | Revision |
| -- | ------- | -------- |
| R1 | **Blocker.** The legend (model space, about 180 mm of paper at 1/50), the title, the level marks and the notes MTEXT (about 45 mm) sit around the plan. With them, a typical 12 × 9 m furnished flat does not fit A3 at 1/50. | **Sheet mode.** `homePlanDrawing(…, { sheet: true })` leaves the title, level marks, notes and legend out of the model entities. It still returns the notes, legend rows and level marks as data. `planSheet` lays them out in **paper space**, in this order of tries: (a) a 180 mm column on the right, above the title block; (b) a band under the plan, left of the title block. The fit check measures the **plan geometry only**. The title block replaces the drawing title. The DXF is unchanged. |
| R2 | **Blocker.** pdf-lib's default `borderWidth` is 0, and then it emits no `w` operator, so lines come out 1 mm thick after the mm scale. Line width and dash are set after the scale. | The PDF writer always passes `borderWidth` and `borderDashArray` **in mm**. A test asserts the `w` and `d` operators in the content stream. |
| R3 | annotationScale reach. | Because of R1, only **in-plan** annotation takes `k`:<ul><li>room label heights and pitch</li><li>raised-floor and zone text</li><li>furniture number text</li><li>door and window text and its 330 offset</li><li>void text</li><li>stair label offset and arrowhead</li><li>dimension offset and text</li></ul>Opening ticks and the furniture front tick are geometry and do not scale. The DXF always uses `k = 1`, so DXF line type scale (LTSCALE) is untouched. A test checks that `furnitureNumbers` clipping is unchanged by `k`. |
| R4 | Dimension text collides with door and window text (330 mm inward). | The dimension line goes **200·k** from the face. The text sits **between the face and the line** (face side), so the band runs 25–150·k. Door and window text spans about 267–393·k. A test checks there is no overlap. Wall-hugging furniture can still cross the dimension lines; this is accepted and stated in the report. |
| R5 | A ±5 mm dedupe tolerance is narrower than the 1 cm text. | Dedupe opposite edges that are parallel within ±2° **and** have equal rounded-cm text. |
| R6 | Fill order: the grey hatch would cover half of each wall stroke. | Sheet order is: all fills, then all strokes, then all text. |
| R7 | Outer walls are a single inner-face line with no poché. | This is a known limitation, stated in the report. Thick lineweight still applies. |
| R8 | Extents. | A real bbox: text boxes from `planTextWidth` (cap height plus descender, rotation, anchor), arc bboxes, inserts expanded through their transform. It starts from content, not (0, 0). |
| R9 | `PLAN_FONT_CAP_HEIGHT_RATIO` does not exist. | Define `PLAN_FONT_CAP_RATIO = PLAN_FONT_CAP_HEIGHT / PLAN_FONT_UNITS_PER_EM` once and use it in both renderers. |
| R10 | Built-in browser PDF viewers ignore PrintScaling. | Keep the preference. Add a "print at 100 % / actual size" hint in the dialog and on the sheet. The scale bar is the real safeguard. |
| R11 | Turkish glyph subsetting. | The local proxy renders "ĞÜŞİÖÇğüşıöç" and checks it with `pdftotext` (this also proves ToUnicode). A pixel check runs on a real wall edge as well as on the scale bar. |
| R12 | Nits. | <ul><li>Absolute SVG commands with spaced arc flags.</li><li>fontkit and Liberation Sans go in `THIRD_PARTY_NOTICES.md`.</li><li>Müşteri comes from `GET /projects/:id` (it includes the client).</li><li>A test covers a name containing an emoji.</li></ul> |

**Owner sign-off needed** (the defaults below are implemented, and each is cheap to change):
- D1: SVG and PDF are drawn from one paper-space model. The PDF step does not parse SVG.
- D6: interior dimensions only.
- D7: DXF dimensions are exploded lines plus text, not an editable DIMENSION entity.
- R1: notes and legend are laid out in paper space on the PDF sheet.

## 8. Implementation notes and known limits (2026-12-14)

- **Layouts:** besides R1's (a) and (b), `planSheet` tries two more: (c) the legend in the band and the notes in a column right of the plan, and (d) the reverse. Without them a 12 × 9 m flat with a 15-row legend does not fit A3 at 1/50.
- **Refusals:** a refusal names its cause. `part: 'plan'` means the plan is too big. `part: 'blocks'` means the plan fits but the legend and notes do not. The dialog's hint follows the current paper and scale: try 1/100, A3, both, or the DXF.
- **Dimensions skipped:** an edge gets no dimension when its line would leave the room, or when its text plus ticks is longer than the edge. A 40 cm return at 1/100 is the typical case.
- **Notes:** in sheet mode the notes are returned unwrapped and wrapped once by drawn width.
- **Code review findings:** all four were fixed:
  - dimension text wider than its edge at 1/100;
  - a stale refusal message after the level or thickness changed;
  - a hint that ignored the current choice;
  - notes wrapped twice.
- **Ruler proxy:** an A3 1/50 PDF rendered at 300 dpi measures as follows:
  - page: 4961 × 3508 px (420 × 297 mm);
  - scale-bar segment pitch: 473 px = 40.05 mm for 2 m (40 mm expected);
  - a 12.00 m wall run: 240.45 mm (240 mm plus the 0.5 mm line width);
  - Turkish text: read back by `pdftotext`.
- **Known limits:**
  - At 1/100 the room labels of small rooms crowd and can overlap.
  - Wall-hugging furniture can cross dimension lines.
  - Outer walls have no poché.
  - A furnished sheet with a long legend can need A3.
