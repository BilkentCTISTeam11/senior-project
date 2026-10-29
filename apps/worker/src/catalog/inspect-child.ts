import {
  inspectImageInProcess,
  inspectModelInProcess,
  type InspectionOptions,
} from './inspect-core.js';
import { inspectionCode } from './errors.js';
import { IS_INSPECTOR_BUNDLE } from './runtime.js';
import type { ImageFacts } from '@keyif/catalog-manifest';
export function listenForInspection(): void {
  process.once(
    'message',
    async (input: {
      root: string;
      path: string;
      kind: 'model' | 'image';
      role: ImageFacts['role'];
      options: InspectionOptions;
    }) => {
      try {
        const result =
          input.kind === 'model'
            ? await inspectModelInProcess(input.root, input.path, input.options)
            : await inspectImageInProcess(input.root, input.path, input.role, input.options);
        process.send?.({ result });
      } catch (error) {
        process.send?.({ error: inspectionCode(error) });
      }
    },
  );
}
if (!IS_INSPECTOR_BUNDLE) listenForInspection();
