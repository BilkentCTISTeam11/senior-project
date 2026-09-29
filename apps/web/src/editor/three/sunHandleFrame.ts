/** Default camera pose while the lighting panel shows the draggable sun or moon. */
export function sunHandleFrame(
  bounds: { cx: number; cz: number; maxX: number; maxZ: number; span: number },
  ceilingHeight: number,
  mode: 'ORBIT' | 'DOLLHOUSE',
): { position: [number, number, number]; target: [number, number, number] } {
  const distance = bounds.span * 3.3;
  if (mode === 'DOLLHOUSE') {
    return {
      target: [bounds.cx, ceilingHeight * 0.35, bounds.cz],
      position: [
        bounds.maxX + distance * 0.6,
        ceilingHeight + distance * 0.55,
        bounds.maxZ + distance * 0.6,
      ],
    };
  }
  return {
    target: [bounds.cx, ceilingHeight * 0.35 + 0.9, bounds.cz],
    position: [
      bounds.cx + distance * 0.55,
      ceilingHeight * 0.9 + distance * 0.35 + 0.9,
      bounds.cz + distance * 0.85,
    ],
  };
}
