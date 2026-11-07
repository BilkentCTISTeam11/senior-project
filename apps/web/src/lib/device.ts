/** Whether this session should use the reduced touch-device rendering budget. */
export function isTouchFirst(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none), (pointer: coarse)').matches
  );
}

export function deviceTier(): 'desktop' | 'touch' {
  return isTouchFirst() ? 'touch' : 'desktop';
}
