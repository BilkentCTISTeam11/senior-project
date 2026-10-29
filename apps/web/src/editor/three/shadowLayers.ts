/** Shell occluders are camera-invisible through disabled color/depth writes.
 * WebGLShadowMap filters objects against the view camera, so that camera includes this layer.
 * Only the exterior shadow camera enables it: ShadowCaster checks this marker per pass and
 * suppresses writes for fixture shadow maps.
 */
export const SHADOW_ONLY_LAYER = 1;
