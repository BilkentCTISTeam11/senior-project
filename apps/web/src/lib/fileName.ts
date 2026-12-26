import { planDxfFileName } from '@keyif/scene-engine';

/** `<name>-<kind>.<extension>`, the design or room name folded to a safe file name like the plan exports. */
export const exportFileName = (name: string, kind: string, extension: string): string =>
  planDxfFileName(name).replace(/-rolove-taslak\.dxf$/, `-${kind}.${extension}`);
