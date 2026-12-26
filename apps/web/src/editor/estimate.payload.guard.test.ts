import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * CV3-09j (spec §5, HANDOFF §7.6): the reference-price estimate, the kitchen's and the storage's, is display only and never enters a
 * save, share or inquiry payload. The API side is pinned by `apps/api/src/rooms/cost-estimate.guard.spec.ts`; this is the web side:
 *  1. only the editor's price and estimate UI files (an allow-list) name the price engine, the rate cards or the estimate helpers;
 *  2. no file that talks to the API (`*.api.ts`, the openings persist hook, the share and messaging code) does, and none imports a
 *     price module, so a request body cannot be built from an estimate.
 * It reads identifiers with the TypeScript compiler API, so comments and strings cannot hide or fake a match.
 */
const WEB_SRC = fileURLToPath(new URL('../', import.meta.url));
const rel = (path: string) => relative(WEB_SRC, path).split(sep).join('/');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) ? [path] : [];
  });
}

/** The price engine, the two rate cards and the estimate helpers (kitchen and storage). */
const PRICE_NAMES =
  /^(referencePrice|ReferencePrice|ReferencePriceLine|ReferencePriceBand|RateCardV1|RENODA_REFERENCE_CARD_V1|StorageRateCardV1|RENODA_STORAGE_REFERENCE_CARD_V1|estimateStorage|priceOfScene|familyBand|scopedTotal|costOf|KitchenEstimateChip|KitchenEstimateGroup)$/;
const PRICE_MODULES = /(^|\/)(kitchenPrice|costOf|KitchenEstimateChip)$/;

interface Scan {
  names: string[];
  imports: string[];
}
function scan(text: string): Scan {
  const source = ts.createSourceFile('x.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: Scan = { names: [], imports: [] };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && PRICE_NAMES.test(node.text)) out.names.push(node.text);
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) out.imports.push(node.moduleSpecifier.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const files = new Map(walk(WEB_SRC).map((path) => [rel(path), scan(readFileSync(path, 'utf8'))]));

/** The files that may name the price surface: the estimate and picker UI and the price helpers of the editor. */
const ALLOWED = [ // EditorShell mounts the chips; it builds no payload (it is not a network file).
  'editor/EditorShell.tsx',
  'editor/KitchenEstimateChip.tsx',
  'editor/KitchenModulePicker.tsx',
  'editor/StorageEditor.tsx', // 09m4: mounts the estimate line in its footer (placement="footer"); builds no payload
  'editor/KitchenOptionPicker.tsx',
  'editor/costOf.ts',
  'editor/export/CostExcelButton.tsx', // task 74: the owner's Excel list of the shown figures; a local file, no payload
  'editor/sheets/estimateRows.ts', // task 74: the sheet's estimate rows, shared with the Excel list
  'editor/kitchenModuleCards.ts',
  'editor/kitchenPickerData.ts',
  'editor/kitchenPrice.ts',
  'editor/sheets/CostSheet.tsx',
  'editor/sheets/AiReview.tsx',
  'editor/ai/ai.store.ts',
];
/** Everything that builds or sends a request body. */
const isNetwork = (file: string) => /\.api\.ts$/.test(file) || /^editor\/(useOpeningsPersist|share\/)/.test(file) || /^messaging\//.test(file) || /^pages\/messages\//.test(file);

describe('the estimate never reaches a payload (web)', () => {
  it('finds the files it is about', () => {
    for (const file of ['editor/kitchenPrice.ts', 'editor/costOf.ts', 'editor/editor.api.ts', 'editor/share/share.api.ts', 'messaging/messaging.api.ts', 'editor/KitchenEstimateChip.tsx'])
      expect(files.has(file), file).toBe(true);
    expect([...files.keys()].filter(isNetwork).length).toBeGreaterThan(8);
  });

  it('only the estimate and picker UI names the price engine, the rate cards and the estimate helpers', () => {
    const offenders = [...files].filter(([file, s]) => s.names.length > 0 && !ALLOWED.includes(file)).map(([file, s]) => [file, [...new Set(s.names)]]);
    expect(offenders).toEqual([]);
    // The allow-list is real: the storage card is used by the files of this part, and the chip and the sheet are among them.
    for (const file of ['editor/kitchenPrice.ts', 'editor/sheets/CostSheet.tsx', 'editor/KitchenOptionPicker.tsx']) expect(files.get(file)!.names).toContain('RENODA_STORAGE_REFERENCE_CARD_V1');
  });

  it('no file that builds or sends a request imports a price module or names the price surface', () => {
    for (const [file, s] of files) {
      if (!isNetwork(file)) continue;
      expect([file, s.names]).toEqual([file, []]);
      expect([file, s.imports.filter((spec) => PRICE_MODULES.test(spec))]).toEqual([file, []]);
    }
  });

  it('the save mutation sends the scene, the base version, the name and the autosave flag, nothing else', () => {
    const text = readFileSync(join(WEB_SRC, 'editor/editor.api.ts'), 'utf8');
    const save = text.slice(text.indexOf('interface SaveDesignBody'), text.indexOf('/** CV2-05v-3b'));
    expect(save).toContain('interface SaveDesignBody {\n  scene: SceneDocument;\n  baseVersion: number;\n  name?: string;\n  autosave?: boolean;\n}');
    expect(save).not.toMatch(/estimate|cardVersion|rateCard/i);
  });

  it('the scanner sees an aliased import, a re-export and a property of the storage card', () => {
    expect(scan(`import { RENODA_STORAGE_REFERENCE_CARD_V1 as card } from '@keyif/scene-schema'; use(card);`).names).toEqual(['RENODA_STORAGE_REFERENCE_CARD_V1']);
    expect(scan(`export { costOf } from './costOf';`)).toEqual({ names: ['costOf'], imports: ['./costOf'] });
    expect(scan(`// RENODA_STORAGE_REFERENCE_CARD_V1\nconst s = 'referencePrice';`).names).toEqual([]);
  });
});
