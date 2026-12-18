type GrossLine = { orderLineId: string; transactionId: string; grossMinor: bigint };

export function allocateClaimRefund(lines: readonly GrossLine[], total: bigint) {
  const gross = lines.reduce((sum, line) => sum + line.grossMinor, 0n);
  if (total <= 0n || total > gross || lines.some((line) => line.grossMinor <= 0n) ||
    new Set(lines.map(({ orderLineId }) => orderLineId)).size !== lines.length ||
    new Set(lines.map(({ transactionId }) => transactionId)).size !== lines.length) return null;
  const shares = lines.map(({ grossMinor, ...line }) => ({ ...line, amountMinor: grossMinor * total / gross, remainder: grossMinor * total % gross }));
  shares.sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return a.orderLineId < b.orderLineId ? -1 : 1;
  });
  const remaining = Number(total - shares.reduce((sum, share) => sum + share.amountMinor, 0n));
  return shares.map(({ orderLineId, transactionId, amountMinor }, index) => ({
    orderLineId, transactionId, amountMinor: amountMinor + (index < remaining ? 1n : 0n),
  })).filter(({ amountMinor }) => amountMinor > 0n);
}
