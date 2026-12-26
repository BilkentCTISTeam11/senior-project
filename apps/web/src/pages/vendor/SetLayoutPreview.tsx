import { type ProductDims, footprintCorners, productKind, setConflicts, arrangeSet, type SetPiece } from '@keyif/scene-engine';
import { useQueries } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { productKey, type VendorProduct, type VendorProductListItem } from '../../vendor/products.api';

interface Props {
  members: readonly { productId: string; offsetXCm: string; offsetYCm: string; offsetZCm: string; rotationDeltaDeg: string }[];
  /** The vendor's products as the member picker has them: names and category slugs. */
  candidates: readonly VendorProductListItem[];
}

const metres = (cm: string) => (Number(cm) || 0) / 100;
const PADDING = 0.15;

/**
 * Top view of the set as it will arrive in a room (z8tj1hu2e1): the floor pieces with their row numbers, arranged automatically
 * when the offsets would put them inside each other. Sizes are the declared catalogue sizes of each piece.
 */
export function SetLayoutPreview({ members, candidates }: Props) {
  const { t } = useTranslation();
  const ids = [...new Set(members.flatMap((m) => (m.productId ? [m.productId] : [])))];
  const details = useQueries({
    queries: ids.map((id) => ({ queryKey: productKey(id), queryFn: () => api<VendorProduct>(`/vendor/products/${id}`) })),
  });
  if (!ids.length) return null;

  const byId = new Map(ids.map((id, i) => [id, details[i]!.data]));
  const listed = new Map(candidates.map((c) => [c.id, c]));
  const pieces: SetPiece[] = [];
  const legend: { number: number; name: string }[] = [];
  let others = false;
  members.forEach((member, index) => {
    const detail = byId.get(member.productId);
    if (!detail?.width || !detail.depth) return;
    if (detail.anchorType !== 'FLOOR') {
      others = true;
      return;
    }
    const dims: ProductDims = {
      productId: detail.id,
      width: detail.width,
      depth: detail.depth,
      height: detail.height,
      anchorType: 'FLOOR',
      categorySlug: listed.get(detail.id)?.category.slug,
    };
    const number = index + 1;
    legend.push({ number, name: listed.get(detail.id)?.name ?? detail.name });
    pieces.push({ id: String(number), dims, x: metres(member.offsetXCm), z: metres(member.offsetZCm), rotationY: (Number(member.rotationDeltaDeg) || 0) * (Math.PI / 180), lift: metres(member.offsetYCm) });
  });

  const loading = details.some((d) => d.isPending);
  const failed = details.some((d) => d.isError);
  const overlapping = setConflicts(pieces).length > 0;
  const drawn = arrangeSet(pieces).pieces.map((p) => ({
    ...p,
    rug: productKind(p.dims, 'FLOOR') === 'rug',
    corners: footprintCorners({ cx: p.x, cz: p.z, width: p.dims.width, depth: p.dims.depth, rotationY: p.rotationY }),
  }));
  // Rugs first, then from the floor up, so a stacked piece is drawn over the one below it.
  drawn.sort((a, b) => Number(b.rug) - Number(a.rug) || (a.lift ?? 0) - (b.lift ?? 0));
  const xs = drawn.flatMap((p) => p.corners.map((c) => c[0]));
  const zs = drawn.flatMap((p) => p.corners.map((c) => c[1]));
  const minX = Math.min(...xs) - PADDING;
  const minZ = Math.min(...zs) - PADDING;
  const width = Math.max(...xs) + PADDING - minX;
  const depth = Math.max(...zs) + PADDING - minZ;
  const font = Math.max(width, depth) / 22;

  return (
    <div className="space-y-2" data-testid="set-layout-preview">
      <p className="text-sm font-medium text-ink-700">{t('vendorProducts.bundle.previewTitle')}</p>
      {overlapping && <Alert tone="warning">{t('vendorProducts.bundle.previewArranged')}</Alert>}
      {failed && <p className="text-sm text-danger-600">{t('vendorProducts.bundle.previewError')}</p>}
      {loading && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {!loading && drawn.length > 0 && (
        <>
          <svg
            viewBox={`${minX} ${minZ} ${width} ${depth}`}
            className="h-64 w-full max-w-md rounded-xl border border-ink-200 text-ink-700"
            role="img"
            aria-label={t('vendorProducts.bundle.previewTitle')}
          >
            {drawn.map((p, index) => (
              <g key={p.id}>
                <polygon
                  points={p.corners.map((c) => `${c[0]},${c[1]}`).join(' ')}
                  fill="currentColor"
                  fillOpacity={p.rug ? 0.05 : 0.14}
                  stroke="currentColor"
                  strokeDasharray={p.rug ? '4 3' : undefined}
                  vectorEffect="non-scaling-stroke"
                />
                {/* A tick towards the piece's front. */}
                {!p.rug && (
                  <line
                    x1={p.x + Math.sin(p.rotationY) * p.dims.depth * 0.25}
                    y1={p.z + Math.cos(p.rotationY) * p.dims.depth * 0.25}
                    x2={p.x + Math.sin(p.rotationY) * p.dims.depth * 0.5}
                    y2={p.z + Math.cos(p.rotationY) * p.dims.depth * 0.5}
                    stroke="currentColor"
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                {/* A rug's number sits in its corner: its middle is usually under another piece. */}
                <text
                  x={p.rug ? p.corners[0]![0] + font : p.x}
                  // Stacked pieces share a middle: each later number goes one line down.
                  y={p.rug ? p.corners[0]![1] + font : p.z + font * drawn.slice(0, index).filter((o) => !o.rug && Math.hypot(o.x - p.x, o.z - p.z) < font).length}
                  fontSize={font}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="currentColor"
                >
                  {p.id}
                </text>
              </g>
            ))}
          </svg>
          <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-500">
            {legend.map((entry) => (
              <li key={entry.number}>
                {entry.number}. {entry.name}
              </li>
            ))}
          </ol>
        </>
      )}
      {others && <p className="text-sm text-ink-500">{t('vendorProducts.bundle.previewFloorOnly')}</p>}
    </div>
  );
}
