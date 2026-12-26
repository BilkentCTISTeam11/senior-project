import qrcode from 'qrcode-generator';
import { useMemo, type SVGProps } from 'react';

/** The modules of a QR code (qrcode-generator, MIT) with its 4-module quiet zone, as one SVG path on a `size` × `size` grid. */
export function qrPath(value: string): { size: number; path: string } {
  const code = qrcode(0, 'M');
  code.addData(value);
  code.make();
  const count = code.getModuleCount();
  const margin = 4;
  let d = '';
  for (let row = 0; row < count; row++)
    for (let col = 0; col < count; col++) if (code.isDark(row, col)) d += `M${col + margin} ${row + margin}h1v1h-1z`;
  return { size: count + margin * 2, path: d };
}

/** Inline SVG QR code, black on white; one path, no innerHTML. */
export function QrCode({ value, label, ...svg }: { value: string; label: string } & SVGProps<SVGSVGElement> & { 'data-testid'?: string; 'data-link'?: string }) {
  const { size, path } = useMemo(() => qrPath(value), [value]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" {...svg}>
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
