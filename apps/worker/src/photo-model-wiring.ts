/**
 * OC-10a part 3c: the worker's own bindings for the two photo-model jobs (`photo-model-jobs.ts`): the pool, the two
 * guarded reads, the one guarded write, the scan measurement and the production render. No delete is bound.
 */
import { PHOTO_MODEL_BUILD_MAX_BYTES } from '@keyif/jobs/photo-model';
import { config } from './config.js';
import { pool } from './db.js';
import type { PhotoModelJobDeps } from './photo-model-jobs.js';
import { renderPhotoModelViews } from './photo-model-render.js';
import { measureRawScan } from './photo-model-scan.js';
import { getObjectCapped, getPhotoModelBuild, putPhotoModelObject } from './storage.js';

/** The most a scan's raw upload may weigh to be measured: Blender's own input cap (`convert.ts`). */
export const PHOTO_MODEL_SCAN_RAW_MAX_BYTES = 60 * 1024 * 1024;

export const photoModelJobDeps: PhotoModelJobDeps = {
  db: pool,
  getScanRaw: (key, signal) => getObjectCapped(key, PHOTO_MODEL_SCAN_RAW_MAX_BYTES, signal),
  getBuild: (key, signal) => getPhotoModelBuild(key, PHOTO_MODEL_BUILD_MAX_BYTES, signal),
  putObject: putPhotoModelObject,
  measure: measureRawScan,
  render: renderPhotoModelViews,
  budget: { maxTriangles: config.ASSET_MAX_TRIANGLES, maxFileBytes: config.ASSET_MAX_FILE_BYTES, maxTexturePx: config.ASSET_MAX_TEXTURE_PX },
};
