/**
 * OC-10a D8 (review B3): the keys of a run's files in the review bucket. ONE validator for the API and the worker: since
 * part 7 this file only hands on what `@keyif/jobs/photo-model` defines (`packages/jobs/src/photo-model-keys.ts`), so the
 * two sides cannot drift. Everything a run stores lies under one prefix, `review/photo-model/<runId>/`:
 *
 *   review/photo-model/<runId>/<n>/build.glb                 the unnormalised GLB, the render job's input (written by the API)
 *   review/photo-model/<runId>/<n>/model-<sha256>.glb        the normalised GLB (written by the worker)
 *   review/photo-model/<runId>/<n>/<sha256>-<view>.png       one of the six renders (written by the worker)
 *
 * The storage methods are `StorageService.putPhotoModelBuild`, `getPhotoModelObject` and `deletePhotoModelRun`.
 */
export {
  isGlbKeyOf,
  parsePhotoModelKey,
  parseRenders,
  PHOTO_MODEL_BUILD_MAX_BYTES,
  PHOTO_MODEL_GLB_MAX_BYTES,
  PHOTO_MODEL_RENDER_MAX_BYTES,
  PHOTO_MODEL_RUN_ID,
  PHOTO_MODEL_VIEWS,
  photoModelBuildKey,
  photoModelGlbKey,
  photoModelRenderKey,
  photoModelRunPrefix,
  type PhotoModelKey,
  type PhotoModelRender,
  type PhotoModelView,
} from '@keyif/jobs/photo-model';
