/**
 * OC-10a D8 (review B3): the keys of a run's files in the review bucket. ONE validator for the API and the worker: since
 * part 7 this file only hands on what `@keyif/jobs/photo-model` defines (`packages/jobs/src/photo-model-keys.ts`), so the
 * two sides cannot drift. Everything a run stores lies under one prefix, `review/photo-model/<runId>/`:
 *
 *   review/photo-model/<runId>/<n>/build.glb                 the unnormalised GLB, the render job's input (written by the API)
 *   review/photo-model/<runId>/<n>/model-<sha256>.glb        the normalised GLB (written by the worker)
 *   review/photo-model/<runId>/<n>/<sha256>-<view>.png       one of the six renders (written by the worker)
 *
 * OC-17 part S0: a DETAILED round's files lie under the same prefix and have a validator of their own,
 * `parsePhotoModelAgentKey` (transcripts `a/<roundId>/t-…json` and `c<j>-…json`, a build's source `a/<roundId>/b<k>/<file>`, one try's output
 * `a/<roundId>/b<k>/w<wait>-<try>/<file>`, and a
 * version's `<n>/script.forma` and `<n>/source.py`); `parsePhotoModelKey` still knows the three forms above only.
 *
 * The storage methods are `StorageService.putPhotoModelBuild`, `getPhotoModelObject` and `deletePhotoModelRun`.
 */
export {
  isGlbKeyOf,
  isSculptOutputKeyOf,
  parsePhotoModelAgentKey,
  parsePhotoModelKey,
  parseRenders,
  PHOTO_MODEL_BUILD_MAX_BYTES,
  PHOTO_MODEL_AGENT_KEY_MAX_LENGTH,
  PHOTO_MODEL_GLB_MAX_BYTES,
  PHOTO_MODEL_MAX_CHECK,
  PHOTO_MODEL_PREVIEW_VIEWS,
  PHOTO_MODEL_RENDER_MAX_BYTES,
  PHOTO_MODEL_RUN_ID,
  PHOTO_MODEL_SCULPT_FILE_MAX_BYTES,
  PHOTO_MODEL_SCULPT_FILES,
  PHOTO_MODEL_SCULPT_OUTPUT_FILES,
  PHOTO_MODEL_SCULPT_SOURCE_FILES,
  PHOTO_MODEL_SCULPT_MAX_BUILD,
  PHOTO_MODEL_TRANSCRIPT_MAX_SEQ,
  PHOTO_MODEL_VERSION_SCRIPT_FILES,
  PHOTO_MODEL_VIEWS,
  photoModelBuildKey,
  photoModelCheckTranscriptKey,
  photoModelGlbKey,
  photoModelPreviewFile,
  photoModelRenderKey,
  photoModelRoundPrefix,
  photoModelRunPrefix,
  photoModelSculptBuildPrefix,
  photoModelSculptOutputKey,
  photoModelSculptOutputPrefix,
  photoModelSculptSourceKey,
  photoModelTranscriptKey,
  photoModelVersionScriptKey,
  type PhotoModelAgentKey,
  type PhotoModelKey,
  type PhotoModelPreviewView,
  type PhotoModelRender,
  type PhotoModelSculptAttempt,
  type PhotoModelSculptFile,
  type PhotoModelSculptOutputFile,
  type PhotoModelSculptSourceFile,
  type PhotoModelTranscriptAfter,
  type PhotoModelVersionScriptFile,
  type PhotoModelView,
} from '@keyif/jobs/photo-model';
