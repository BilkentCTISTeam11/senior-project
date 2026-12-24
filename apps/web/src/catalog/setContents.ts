/** OC-42: what a set holds, one line per product in the set's order; a product placed several times is counted. */
export function setContents<M extends { product: { id: string } }>(members: readonly M[]): { member: M; count: number }[] {
  const lines = new Map<string, { member: M; count: number }>();
  for (const member of members) {
    const line = lines.get(member.product.id);
    if (line) line.count += 1;
    else lines.set(member.product.id, { member, count: 1 });
  }
  return [...lines.values()];
}
