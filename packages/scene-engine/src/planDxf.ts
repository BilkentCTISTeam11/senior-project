import { dimensionGeometry } from './planAnnotation';
import type { PlanBlock, PlanDrawing, PlanEntity, PlanLayer, PlanPoint } from './planDrawing';

/**
 * P3-8c §5: the DXF writer. `planDrawingToDxf(drawing)` is pure, has no dependency and writes ASCII DXF R2000 (AC1015) by
 * hand: HEADER, TABLES, BLOCKS, ENTITIES, OBJECTS; a handle on everything with `$HANDSEED` above the highest; LWPOLYLINE
 * with the closed flag and no repeated first vertex; SOLID HATCH with polyline boundary paths; ARC (counter-clockwise);
 * INSERT; TEXT and MTEXT. Non-ASCII characters are written as `\U+XXXX`; numbers use fixed notation with at most three
 * decimals; the file is deterministic (no dates, no user data: `$LASTSAVEDBY` is left out, `$TDCREATE`/`$TDUPDATE` are a
 * fixed neutral value).
 *
 * Axis map: DXF X = drawing x, DXF Y = -(drawing y) (the plan's "up" is -z), which is not a mirror. Block geometry goes
 * through the same map, so an INSERT keeps its scale and gets the rotation -theta. Not verified here: opening in AutoCAD
 * (no LAYOUT objects are written, so AutoCAD rebuilds its layouts), LibreCAD and an `ezdxf` audit; see the validation note.
 */

/** A neutral Julian date (2000-01-01) for `$TDCREATE` and `$TDUPDATE`. */
const NEUTRAL_JULIAN_DATE = '2451544.5';

/** Group value for a number: fixed notation, at most three decimals, never an exponent, never "-0". */
export function dxfNumber(v: number): string {
  if (!Number.isFinite(v)) return '0.0';
  let s = v.toFixed(3);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '.0');
  return s === '-0.0' ? '0.0' : s;
}

/**
 * Text for a TEXT/MTEXT group: control characters out, every non-ASCII character as `\U+XXXX`, characters outside the BMP
 * (emoji) as `?`. A literal backslash is written `\U+005C` and `^` and `%` as their `\U+` forms, so no character of a name
 * can be read as a formatting code (`\U+0041`, `^J`, `%%c`). With `mtext`, `\`, `{` and `}` are written escaped (`\\`, `\{`, `\}`); the caller joins lines with `\P`.
 */
export function dxfText(text: string, mtext = false): string {
  let out = '';
  for (const ch of text.replace(/\p{Cc}+/gu, ' ')) {
    const cp = ch.codePointAt(0)!;
    if (cp > 0xffff) out += '?';
    else if (mtext && (ch === '\\' || ch === '{' || ch === '}')) out += `\\${ch}`;
    else if (cp >= 0x80 || ch === '\\' || ch === '^' || ch === '%') out += `\\U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    else out += ch;
  }
  return out;
}

/** A layer or block name: ASCII letters, digits, `_`, `-` and `$` only. */
export function dxfName(name: string): string {
  const folded = name.replace(/[^A-Za-z0-9_$-]/g, '_');
  return folded.length > 0 ? folded : '_';
}

const deg = (rad: number) => (rad * 180) / Math.PI;
const wrapDeg = (d: number) => ((d % 360) + 360) % 360;

class Dxf {
  readonly lines: string[] = [];
  g(code: number, value: string | number): void {
    this.lines.push(String(code), typeof value === 'number' ? dxfNumber(value) : value);
  }
  int(code: number, value: number): void {
    this.lines.push(String(code), String(Math.trunc(value)));
  }
}

interface Extents { x0: number; y0: number; x1: number; y1: number }
const emptyExtents = (): Extents => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const grow = (e: Extents, x: number, y: number) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  e.x0 = Math.min(e.x0, x); e.y0 = Math.min(e.y0, y); e.x1 = Math.max(e.x1, x); e.y1 = Math.max(e.y1, y);
};

/** The DXF file of a drawing. */
export function planDrawingToDxf(drawing: PlanDrawing): string {
  let nextHandle = 0x10;
  const handle = (): string => (nextHandle++).toString(16).toUpperCase();
  const flip = (p: PlanPoint): PlanPoint => [p[0], -p[1]];

  // Layers: the drawing's, plus any layer an entity uses that it forgot to declare, plus layer 0.
  const layers: PlanLayer[] = [{ name: '0', color: 7, lineweight: 25 }, ...drawing.layers.filter((l) => l.name !== '0')];
  const known = new Set(layers.map((l) => dxfName(l.name)));
  const noteLayer = (name: string) => {
    const n = dxfName(name);
    if (!known.has(n)) { known.add(n); layers.push({ name: n, color: 7, lineweight: 25 }); }
  };
  for (const e of drawing.entities) noteLayer(e.layer);

  // Handles that other records point at.
  const tableHandle = { VPORT: handle(), LTYPE: handle(), LAYER: handle(), STYLE: handle(), VIEW: handle(), UCS: handle(), APPID: handle(), DIMSTYLE: handle(), BLOCK_RECORD: handle() };
  const styleHandle = handle();
  const modelRecord = handle(), paperRecord = handle();
  const blockRecords = new Map<string, string>(drawing.blocks.map((b) => [dxfName(b.name), handle()]));
  const rootDict = handle(), groupDict = handle();

  // ---- blocks and entities ------------------------------------------------------------------------------------------
  const ext = emptyExtents();

  const entity = (w: Dxf, type: string, owner: string, layer: string, sub: string, inBlock: boolean, linetype?: string, patternScale?: number): void => {
    w.g(0, type);
    w.g(5, handle());
    w.g(330, owner);
    w.g(100, 'AcDbEntity');
    w.g(8, inBlock ? '0' : dxfName(layer));
    if (linetype) w.g(6, linetype);
    if (inBlock) w.int(62, 0); // BYBLOCK: the block takes the colour of the layer it is inserted on
    if (patternScale !== undefined) w.g(48, patternScale);
    w.g(100, sub);
  };

  const writeEntity = (w: Dxf, e: PlanEntity, owner: string, inBlock: boolean): void => {
    switch (e.kind) {
      case 'line': {
        const a = flip(e.a), b = flip(e.b);
        entity(w, 'LINE', owner, e.layer, 'AcDbLine', inBlock, e.dashed ? 'DASHED' : undefined);
        w.g(10, a[0]); w.g(20, a[1]); w.g(30, 0);
        w.g(11, b[0]); w.g(21, b[1]); w.g(31, 0);
        if (!inBlock) { grow(ext, a[0], a[1]); grow(ext, b[0], b[1]); }
        return;
      }
      case 'polyline': {
        const dashdot = e.linetype === 'dashdot';
        entity(w, 'LWPOLYLINE', owner, e.layer, 'AcDbPolyline', inBlock, dashdot ? 'DASHDOT' : e.dashed || e.linetype === 'dashed' ? 'DASHED' : undefined, e.patternScale);
        w.int(90, e.points.length);
        // 128 (PLINEGEN): the pattern runs on through the vertices instead of starting anew at each.
        w.int(70, (e.closed ? 1 : 0) + (dashdot || e.patternScale !== undefined ? 128 : 0));
        w.g(43, e.width ?? 0);
        for (const p of e.points) {
          const f = flip(p);
          w.g(10, f[0]); w.g(20, f[1]);
          if (!inBlock) grow(ext, f[0], f[1]);
        }
        return;
      }
      case 'arc': {
        const c = flip(e.centre);
        // Angles after the axis map; the short way from `from` to `to`, written counter-clockwise (a swap when it runs clockwise).
        const a1 = Math.atan2(-(e.from[1] - e.centre[1]), e.from[0] - e.centre[0]);
        const a2 = Math.atan2(-(e.to[1] - e.centre[1]), e.to[0] - e.centre[0]);
        let delta = a2 - a1;
        while (delta > Math.PI) delta -= 2 * Math.PI;
        while (delta <= -Math.PI) delta += 2 * Math.PI;
        const [start, end] = delta >= 0 ? [a1, a2] : [a2, a1];
        entity(w, 'ARC', owner, e.layer, 'AcDbCircle', inBlock);
        w.g(10, c[0]); w.g(20, c[1]); w.g(30, 0);
        w.g(40, e.radius);
        w.g(100, 'AcDbArc');
        w.g(50, wrapDeg(deg(start)));
        w.g(51, wrapDeg(deg(end)));
        if (!inBlock) { grow(ext, c[0] - e.radius, c[1] - e.radius); grow(ext, c[0] + e.radius, c[1] + e.radius); }
        return;
      }
      case 'hatch': {
        entity(w, 'HATCH', owner, e.layer, 'AcDbHatch', inBlock);
        w.g(10, 0); w.g(20, 0); w.g(30, 0);
        w.g(210, 0); w.g(220, 0); w.g(230, 1);
        w.g(2, 'SOLID');
        w.int(70, 1); // solid fill
        w.int(71, 0); // not associative
        w.int(91, e.loops.length);
        e.loops.forEach((loop, i) => {
          w.int(92, i === 0 ? 3 : 2); // polyline path, the first one external
          w.int(72, 0); // no bulges
          w.int(73, 1); // closed
          w.int(93, loop.length);
          for (const p of loop) {
            const f = flip(p);
            w.g(10, f[0]); w.g(20, f[1]);
            if (!inBlock) grow(ext, f[0], f[1]);
          }
          w.int(97, 0); // no source boundary objects
        });
        w.int(75, 0);
        w.int(76, 1);
        w.int(98, 0);
        return;
      }
      case 'text': {
        const f = flip(e.at);
        entity(w, 'TEXT', owner, e.layer, 'AcDbText', inBlock);
        w.g(10, f[0]); w.g(20, f[1]); w.g(30, 0);
        w.g(40, e.height);
        w.g(1, dxfText(e.text));
        if (e.rotation) w.g(50, wrapDeg(-deg(e.rotation)));
        w.g(7, 'STANDARD');
        if (e.align === 'center') {
          w.int(72, 1);
          w.g(11, f[0]); w.g(21, f[1]); w.g(31, 0);
        }
        w.g(100, 'AcDbText');
        if (e.align === 'center') w.int(73, 0);
        if (!inBlock) grow(ext, f[0], f[1]);
        return;
      }
      case 'mtext': {
        const f = flip(e.at);
        entity(w, 'MTEXT', owner, e.layer, 'AcDbMText', inBlock);
        w.g(10, f[0]); w.g(20, f[1]); w.g(30, 0);
        w.g(40, e.height);
        w.g(41, 0); // no wrapping: the lines are broken already
        w.int(71, 1); // attached top-left
        w.int(72, 1);
        const body = e.lines.map((l) => dxfText(l, true)).join('\\P');
        // Chunks of at most 240 characters that never cut an escape (`\\U+XXXX`, `\\P`, `\\\\`) in two.
        const chunks: string[] = [];
        let cur = '';
        for (const token of body.match(/\\U\+[0-9A-F]{4}|\\[\\{}P]|[\s\S]/g) ?? []) {
          if (cur.length + token.length > 240) { chunks.push(cur); cur = ''; }
          cur += token;
        }
        chunks.push(cur);
        chunks.slice(0, -1).forEach((c) => w.g(3, c));
        w.g(1, chunks[chunks.length - 1] ?? '');
        w.g(7, 'STANDARD');
        if (!inBlock) grow(ext, f[0], f[1]);
        return;
      }
      case 'dimension': {
        // PRO-V1-4 D7: exploded on its layer (no AcDbDimension, no DIMSTYLE record, no anonymous *D block): two extension lines,
        // the dimension line, two 45° tick LINEs and a centred TEXT, all from `dimensionGeometry`, the parts the paper sheet draws.
        const g = dimensionGeometry(e);
        for (const [a, b] of [...g.extension, g.line, ...g.ticks]) writeEntity(w, { kind: 'line', layer: e.layer, a, b }, owner, inBlock);
        writeEntity(w, { kind: 'text', layer: e.layer, at: g.text.at, height: g.text.size, text: g.text.text, rotation: g.text.rotation, align: 'center' }, owner, inBlock);
        return;
      }
      case 'insert': {
        const f = flip(e.at);
        entity(w, 'INSERT', owner, e.layer, 'AcDbBlockReference', inBlock);
        w.g(2, dxfName(e.block));
        w.g(10, f[0]); w.g(20, f[1]); w.g(30, 0);
        w.g(41, e.scale[0]); w.g(42, e.scale[1]); w.g(43, 1);
        w.g(50, wrapDeg(-deg(e.rotation)));
        if (!inBlock) grow(ext, f[0], f[1]);
        return;
      }
    }
  };

  const blocksSection = new Dxf();
  const writeBlock = (name: string, record: string, entities: readonly PlanEntity[], paper: boolean): void => {
    blocksSection.g(0, 'BLOCK');
    blocksSection.g(5, handle());
    blocksSection.g(330, record);
    blocksSection.g(100, 'AcDbEntity');
    if (paper) blocksSection.int(67, 1);
    blocksSection.g(8, '0');
    blocksSection.g(100, 'AcDbBlockBegin');
    blocksSection.g(2, name);
    blocksSection.int(70, 0);
    blocksSection.g(10, 0); blocksSection.g(20, 0); blocksSection.g(30, 0);
    blocksSection.g(3, name);
    blocksSection.g(1, '');
    for (const e of entities) writeEntity(blocksSection, e, record, true);
    blocksSection.g(0, 'ENDBLK');
    blocksSection.g(5, handle());
    blocksSection.g(330, record);
    blocksSection.g(100, 'AcDbEntity');
    if (paper) blocksSection.int(67, 1);
    blocksSection.g(8, '0');
    blocksSection.g(100, 'AcDbBlockEnd');
  };
  writeBlock('*Model_Space', modelRecord, [], false);
  writeBlock('*Paper_Space', paperRecord, [], true);
  const blocks: readonly PlanBlock[] = drawing.blocks;
  for (const b of blocks) writeBlock(dxfName(b.name), blockRecords.get(dxfName(b.name))!, b.entities, false);

  const entitiesSection = new Dxf();
  for (const e of drawing.entities) {
    if (e.kind === 'insert' && !blockRecords.has(dxfName(e.block))) continue; // an undefined block would corrupt the file
    writeEntity(entitiesSection, e, modelRecord, false);
  }

  // ---- tables -----------------------------------------------------------------------------------------------------------
  const tables = new Dxf();
  const table = (name: keyof typeof tableHandle, count: number, body: (w: Dxf) => void, extra?: (w: Dxf) => void): void => {
    tables.g(0, 'TABLE');
    tables.g(2, name);
    tables.g(5, tableHandle[name]);
    tables.g(330, '0');
    tables.g(100, 'AcDbSymbolTable');
    tables.int(70, count);
    extra?.(tables);
    body(tables);
    tables.g(0, 'ENDTAB');
  };
  const record = (w: Dxf, type: string, name: string, owner: string, sub: string, h?: string): void => {
    w.g(0, type);
    if (type === 'DIMSTYLE') w.g(105, h ?? handle()); else w.g(5, h ?? handle());
    w.g(330, owner);
    w.g(100, 'AcDbSymbolTableRecord');
    w.g(100, sub);
    w.g(2, name);
  };
  const height = Math.max(1000, Number.isFinite(ext.y1 - ext.y0) ? ext.y1 - ext.y0 : 1000);
  const centre: [number, number] = Number.isFinite(ext.x0) ? [(ext.x0 + ext.x1) / 2, (ext.y0 + ext.y1) / 2] : [0, 0];
  table('VPORT', 1, (w) => {
    record(w, 'VPORT', '*Active', tableHandle.VPORT, 'AcDbViewportTableRecord');
    w.int(70, 0);
    w.g(10, 0); w.g(20, 0); w.g(11, 1); w.g(21, 1);
    w.g(12, centre[0]); w.g(22, centre[1]);
    w.g(13, 0); w.g(23, 0); w.g(14, 10); w.g(24, 10); w.g(15, 10); w.g(25, 10);
    w.g(16, 0); w.g(26, 0); w.g(36, 1);
    w.g(17, 0); w.g(27, 0); w.g(37, 0);
    w.g(40, height * 1.2); w.g(41, 1.5); w.g(42, 50); w.g(43, 0); w.g(44, 0); w.g(50, 0); w.g(51, 0);
    w.int(71, 0); w.int(72, 100); w.int(73, 1); w.int(74, 3); w.int(75, 0); w.int(76, 0); w.int(77, 0); w.int(78, 0);
  });
  // Only a drawing that uses it has the dash-dot type: the files of the floor plan stay as they were.
  const dashdot = [...drawing.entities, ...drawing.blocks.flatMap((b) => b.entities)].some((e) => e.kind === 'polyline' && e.linetype === 'dashdot');
  table('LTYPE', dashdot ? 5 : 4, (w) => {
    record(w, 'LTYPE', 'BYBLOCK', tableHandle.LTYPE, 'AcDbLinetypeTableRecord');
    w.int(70, 0); w.g(3, ''); w.int(72, 65); w.int(73, 0); w.g(40, 0);
    record(w, 'LTYPE', 'BYLAYER', tableHandle.LTYPE, 'AcDbLinetypeTableRecord');
    w.int(70, 0); w.g(3, ''); w.int(72, 65); w.int(73, 0); w.g(40, 0);
    record(w, 'LTYPE', 'CONTINUOUS', tableHandle.LTYPE, 'AcDbLinetypeTableRecord');
    w.int(70, 0); w.g(3, 'Solid line'); w.int(72, 65); w.int(73, 0); w.g(40, 0);
    record(w, 'LTYPE', 'DASHED', tableHandle.LTYPE, 'AcDbLinetypeTableRecord');
    w.int(70, 0); w.g(3, 'Dashed __ __ __ __'); w.int(72, 65); w.int(73, 2); w.g(40, 300);
    w.g(49, 200); w.int(74, 0);
    w.g(49, -100); w.int(74, 0);
    if (!dashdot) return;
    record(w, 'LTYPE', 'DASHDOT', tableHandle.LTYPE, 'AcDbLinetypeTableRecord');
    w.int(70, 0); w.g(3, 'Dash dot __ . __ . __'); w.int(72, 65); w.int(73, 4); w.g(40, 325);
    for (const part of [200, -50, 25, -50]) { w.g(49, part); w.int(74, 0); }
  });
  table('LAYER', layers.length, (w) => {
    for (const l of layers) {
      record(w, 'LAYER', dxfName(l.name), tableHandle.LAYER, 'AcDbLayerTableRecord');
      w.int(70, 0);
      w.int(62, l.color);
      w.g(6, 'CONTINUOUS');
      w.int(370, l.lineweight);
    }
  });
  table('STYLE', 1, (w) => {
    record(w, 'STYLE', 'STANDARD', tableHandle.STYLE, 'AcDbTextStyleTableRecord', styleHandle);
    w.int(70, 0); w.g(40, 0); w.g(41, 1); w.g(50, 0); w.int(71, 0); w.g(42, 125); w.g(3, 'arial.ttf'); w.g(4, '');
  });
  table('VIEW', 0, () => undefined);
  table('UCS', 0, () => undefined);
  table('APPID', 1, (w) => {
    record(w, 'APPID', 'ACAD', tableHandle.APPID, 'AcDbRegAppTableRecord');
    w.int(70, 0);
  });
  table('DIMSTYLE', 1, (w) => {
    record(w, 'DIMSTYLE', 'STANDARD', tableHandle.DIMSTYLE, 'AcDbDimStyleTableRecord');
    w.int(70, 0);
    w.g(40, 1); w.g(41, 125); w.g(42, 31.25); w.g(43, 187.5); w.g(44, 125);
    w.g(140, 125); w.g(141, 125); w.g(147, 31.25);
    w.int(71, 0); w.int(72, 0); w.int(73, 0); w.int(74, 0); w.int(75, 0); w.int(76, 0); w.int(77, 1); w.int(78, 8);
    w.int(171, 3); w.int(172, 1); w.int(173, 0); w.int(174, 0); w.int(175, 0); w.int(176, 0); w.int(177, 0); w.int(178, 0);
    w.g(340, styleHandle);
  }, (w) => { w.g(100, 'AcDbDimStyleTable'); w.int(71, 1); });
  table('BLOCK_RECORD', 2 + blocks.length, (w) => {
    record(w, 'BLOCK_RECORD', '*Model_Space', tableHandle.BLOCK_RECORD, 'AcDbBlockTableRecord', modelRecord);
    record(w, 'BLOCK_RECORD', '*Paper_Space', tableHandle.BLOCK_RECORD, 'AcDbBlockTableRecord', paperRecord);
    for (const b of blocks) record(w, 'BLOCK_RECORD', dxfName(b.name), tableHandle.BLOCK_RECORD, 'AcDbBlockTableRecord', blockRecords.get(dxfName(b.name))!);
  });

  // ---- objects ----------------------------------------------------------------------------------------------------------
  const objects = new Dxf();
  objects.g(0, 'DICTIONARY'); objects.g(5, rootDict); objects.g(330, '0'); objects.g(100, 'AcDbDictionary'); objects.int(281, 1);
  objects.g(3, 'ACAD_GROUP'); objects.g(350, groupDict);
  objects.g(0, 'DICTIONARY'); objects.g(5, groupDict); objects.g(330, rootDict); objects.g(100, 'AcDbDictionary'); objects.int(281, 1);

  // ---- assemble -----------------------------------------------------------------------------------------------------------
  const file = new Dxf();
  const lo = Number.isFinite(ext.x0) ? ext : { x0: 0, y0: 0, x1: 0, y1: 0 };
  file.g(0, 'SECTION'); file.g(2, 'HEADER');
  file.g(9, '$ACADVER'); file.g(1, 'AC1015');
  file.g(9, '$HANDSEED'); file.g(5, nextHandle.toString(16).toUpperCase());
  file.g(9, '$INSBASE'); file.g(10, 0); file.g(20, 0); file.g(30, 0);
  file.g(9, '$EXTMIN'); file.g(10, lo.x0); file.g(20, lo.y0); file.g(30, 0);
  file.g(9, '$EXTMAX'); file.g(10, lo.x1); file.g(20, lo.y1); file.g(30, 0);
  file.g(9, '$LIMMIN'); file.g(10, 0); file.g(20, 0);
  file.g(9, '$LIMMAX'); file.g(10, 420); file.g(20, 297);
  file.g(9, '$LTSCALE'); file.g(40, 1);
  file.g(9, '$INSUNITS'); file.int(70, 4);
  file.g(9, '$MEASUREMENT'); file.int(70, 1);
  file.g(9, '$LUNITS'); file.int(70, 2);
  file.g(9, '$LUPREC'); file.int(70, 3);
  file.g(9, '$DWGCODEPAGE'); file.g(3, 'ANSI_1252');
  file.g(9, '$TEXTSTYLE'); file.g(7, 'STANDARD');
  file.g(9, '$CLAYER'); file.g(8, '0');
  file.g(9, '$CELTYPE'); file.g(6, 'BYLAYER');
  file.g(9, '$CECOLOR'); file.int(62, 256);
  file.g(9, '$DIMSTYLE'); file.g(2, 'STANDARD');
  file.g(9, '$TDCREATE'); file.g(40, NEUTRAL_JULIAN_DATE);
  file.g(9, '$TDUPDATE'); file.g(40, NEUTRAL_JULIAN_DATE);
  file.g(9, '$TDINDWG'); file.g(40, 0);
  file.g(0, 'ENDSEC');
  file.g(0, 'SECTION'); file.g(2, 'TABLES'); file.lines.push(...tables.lines); file.g(0, 'ENDSEC');
  file.g(0, 'SECTION'); file.g(2, 'BLOCKS'); file.lines.push(...blocksSection.lines); file.g(0, 'ENDSEC');
  file.g(0, 'SECTION'); file.g(2, 'ENTITIES'); file.lines.push(...entitiesSection.lines); file.g(0, 'ENDSEC');
  file.g(0, 'SECTION'); file.g(2, 'OBJECTS'); file.lines.push(...objects.lines); file.g(0, 'ENDSEC');
  file.g(0, 'EOF');
  return `${file.lines.join('\n')}\n`;
}

const FOLD: Readonly<Record<string, string>> = { ı: 'i', İ: 'I', ş: 's', Ş: 'S', ğ: 'g', Ğ: 'G', ç: 'c', Ç: 'C', ö: 'o', Ö: 'O', ü: 'u', Ü: 'U', ß: 'ss', ø: 'o', Ø: 'O', æ: 'ae', Æ: 'AE', đ: 'd', Đ: 'D', ł: 'l', Ł: 'L' };

/** ASCII fold of a name for a file name: Turkish letters mapped by hand (`ı` does not decompose), then diacritics stripped. */
function foldAscii(text: string): string {
  const mapped = [...text].map((c) => FOLD[c] ?? c).join('');
  return mapped.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
}

/** `<home>-<level>-<sheet>.dxf`, ASCII folded; the level segment is left out when there is none. */
export function planDxfFileName(homeName: string, levelName?: string | null, sheet: 'rolove-taslak' | 'tavan' = 'rolove-taslak'): string {
  const seg = (t: string) => foldAscii(t).slice(0, 80).replace(/-+$/, '');
  const parts = [seg(homeName) || 'ev', levelName ? seg(levelName) : '', sheet].filter(Boolean);
  return `${parts.join('-')}.dxf`;
}
