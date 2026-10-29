/** Read the live controls only when entering a picker; camera animation never writes editor state. */
let reader: (() => { x: number; z: number } | null) | null = null;
export function registerSurfaceCameraTarget(read: NonNullable<typeof reader>) {
  reader = read;
  return () => {
    if (reader === read) reader = null;
  };
}
export function surfaceCameraTarget() {
  return reader?.() ?? { x: 0, z: 0 };
}
