# Task 74: Excel list of the cost

ClickUp z8tj1jbe9f. Web only; no API change, no new dependency.

## Goal and acceptance

The file opens in Excel with Turkish letters, numbers and totals intact.

## Writer

`apps/web/src/lib/xlsx.ts`: a store-only zip (CRC32, UTF-8 names) with one or more sheets, inline-string text cells (XML-escaped, characters
XML does not allow removed; never formulas, so no CSV-style apostrophe), real number cells, one money format, bold header and total rows,
column widths, a frozen header row and valid unique sheet names. Values are written, not formulas: a total does not recalculate when a
cell is edited.

## Lists

- **Home design cost sheet:** "Download Excel" beside the CSV button. Both use the same rows (`homeDesignCostRows`); the CSV output is
  unchanged. File: the CSV's name with `.xlsx`.
- **Editor cost sheet (one room), owner only:** products with equal product, variant and unit price as one row with a quantity; surfaces with
  quantity and unit; made-to-measure modules with dimensions; worktop, plinth and cornice with finish and length; off-platform products;
  vendor subtotals, Renoda total and grand total as the sheet shows them. Unpriced rows have empty price cells, not 0. File
  `<design name, ASCII folded>-maliyet.xlsx`.
- Indicative estimates (kitchen, storage, walls, lighting) are on a second sheet named "not in total", in the sheet's whole-lira figures
  (VAT included), so summing a column of the first sheet never picks them up. The budget target (task 73) is not exported.

## Files

`apps/web/src/lib/{xlsx.ts,fileName.ts}`; `rooms/{homeDesignCostCsv.ts,homeDesignCostXlsx.ts,HomeDesignCostSheet.tsx}`;
`editor/export/`; `editor/sheets/{estimateRows.ts,runPartRows.ts}` and small extractions from `CostSheet.tsx`, `SurfaceCostLines.tsx`,
`wallTool/WallEstimate.tsx` so the sheet and the list share their texts.

## Checked

Sample workbooks open with openpyxl (Turkish letters, `&`, `<`, a name starting with `=` as text, decimals) and pass `unzip -t`.

## Open

- Opening in Microsoft Excel itself: not checked. Browser: `e2e/share-budget-excel.spec.ts` downloads the editor list; the home design button is covered by unit tests only.
