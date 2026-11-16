// earcut 3.x ships no type declarations; polygon-clipping's own ones declare named exports only, but its ESM and CJS
// builds only expose a default export, so the code uses the default import (typed here).
declare module 'earcut' {
  /** Returns triangle indices into the flat vertex list (2 numbers per vertex); `holeIndices` are vertex indices. */
  export default function earcut(data: ArrayLike<number>, holeIndices?: ArrayLike<number> | null, dim?: number): number[];
}
declare module 'polygon-clipping' {
  type Pair = [number, number];
  type Ring = Pair[];
  type Polygon = Ring[];
  type MultiPolygon = Polygon[];
  type Geom = Polygon | MultiPolygon;
  const polygonClipping: {
    union(geom: Geom, ...geoms: Geom[]): MultiPolygon;
    intersection(geom: Geom, ...geoms: Geom[]): MultiPolygon;
    difference(subject: Geom, ...clips: Geom[]): MultiPolygon;
    xor(geom: Geom, ...geoms: Geom[]): MultiPolygon;
  };
  export default polygonClipping;
}
