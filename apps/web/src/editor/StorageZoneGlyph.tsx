/** CV3-09 §7.6 — the small drawing of a zone's kind (shelf lines, a hanging rail with hangers, drawer fronts with pulls), shared by the interior editor's elevation and the read-only thumbnails. */
import type { StorageZoneKind } from '@keyif/scene-schema';

export function ZoneGlyph({ kind, n, x, y, w, h }: { kind: StorageZoneKind; n: number; x: number; y: number; w: number; h: number }) {
  if (w < 14 || h < 10) return null;
  if (kind === 'HANG') {
    const ry = y + Math.min(10, h * 0.2);
    return (
      <g stroke="currentColor" strokeWidth={1.5} fill="none" opacity={0.55}>
        <line x1={x + 4} x2={x + w - 4} y1={ry} y2={ry} />
        {[0.3, 0.5, 0.7].map((f) => (
          <path key={f} d={`M ${x + w * f} ${ry} l -4 ${Math.min(h * 0.5, 36)} h 8 z`} />
        ))}
      </g>
    );
  }
  const lines = kind === 'DRAWERS' ? Math.max(0, n - 1) : n;
  return (
    <g stroke="currentColor" strokeWidth={1.5} opacity={0.55}>
      {Array.from({ length: lines }, (_, i) => {
        const ly = y + (h * (i + 1)) / (n + (kind === 'DRAWERS' ? 0 : 1));
        return <line key={i} x1={x + 3} x2={x + w - 3} y1={ly} y2={ly} />;
      })}
      {kind === 'DRAWERS' &&
        Array.from({ length: n }, (_, i) => {
          const cy = y + (h * (i + 0.5)) / n;
          return <line key={`h${i}`} x1={x + w / 2 - 6} x2={x + w / 2 + 6} y1={cy} y2={cy} strokeWidth={2.5} />;
        })}
    </g>
  );
}
