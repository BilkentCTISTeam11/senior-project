/**
 * @keyif/photo-model (OC-10a part 1b) — the pure build of a model from photos: a draft, a declared size and the
 * product's photos in; a GLB and a report out. No database, queue, storage, network or Blender, and no module-level
 * state. `runPhotoModelBuild` runs one build in a `worker_threads` thread (`./thread` is that thread's entry file).
 */
export * from './build.js';
export * from './checks/index.js';
export * from './closeups.js';
export * from './glb.js';
export * from './looks.js';
export * from './photos.js';
export * from './rectify.js';
export * from './run-in-thread.js';
export * from './run-skeleton-in-thread.js';
export * from './sheet.js';
export * from './swatch.js';
export * from './views.js';
export * from './fit/index.js';
export * from './economics/cost.js';
