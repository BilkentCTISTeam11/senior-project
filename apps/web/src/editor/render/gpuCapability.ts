/**
 * LV-8i-1c: what the render needs from the device, and the WebGPU device request with explicit limits. NO three.js imports: the editor's
 * entry chunk may use this to answer "can this device render?" without loading the tracer chunk.
 *
 * Why we create the device ourselves: `WebGPURenderer` asks for a 'compatibility' adapter and an EMPTY `requiredLimits` unless it is handed a
 * device, and the path tracer requests nothing itself, so on a stock device its kernels (many storage buffers per stage) would run against
 * the spec defaults. We ask for what the adapter offers on the limits below and report asked vs granted. The `estimatedMin` column is OUR
 * estimate of what the wavefront kernels need (the library documents no minimum); the decisive evidence is whether the first trace
 * compiles without a validation error.
 */

export interface GpuAdapterInfoLike {
  vendor?: string;
  architecture?: string;
}

export interface GpuDeviceLike {
  limits: Record<string, number>;
  features: ReadonlySet<string>;
  lost: Promise<{ reason?: string; message?: string }>;
  queue: { onSubmittedWorkDone(): Promise<void> };
  destroy(): void;
  addEventListener(type: 'uncapturederror', listener: (event: { error?: { message?: string } }) => void, options?: { signal?: AbortSignal }): void;
}

export interface GpuAdapterLike {
  features: ReadonlySet<string>;
  limits: Record<string, number>;
  info?: GpuAdapterInfoLike;
  requestDevice(descriptor?: { requiredFeatures?: string[]; requiredLimits?: Record<string, number> }): Promise<GpuDeviceLike>;
}

export interface GpuLike {
  requestAdapter(options?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<GpuAdapterLike | null>;
}

export function getGpu(): GpuLike | null {
  const gpu = (navigator as unknown as { gpu?: GpuLike }).gpu;
  return gpu ?? null;
}

/** [limit, our estimate of the minimum the tracer needs]. The estimates are not from the library's documentation. */
export const LIMITS: readonly (readonly [string, number])[] = [
  ['maxStorageBuffersPerShaderStage', 10],
  ['maxStorageBufferBindingSize', 268435456],
  ['maxBufferSize', 268435456],
  ['maxStorageTexturesPerShaderStage', 4],
  ['maxSampledTexturesPerShaderStage', 16],
  ['maxSamplersPerShaderStage', 16],
  ['maxBindGroups', 4],
  ['maxBindingsPerBindGroup', 1000],
  ['maxComputeInvocationsPerWorkgroup', 256],
  ['maxComputeWorkgroupSizeX', 256],
  ['maxComputeWorkgroupSizeY', 256],
  ['maxComputeWorkgroupSizeZ', 64],
  ['maxComputeWorkgroupStorageSize', 16384],
  ['maxComputeWorkgroupsPerDimension', 65535],
  ['maxTextureDimension2D', 8192],
  ['maxTextureArrayLayers', 256],
  ['maxUniformBufferBindingSize', 65536],
];

/** The hard floor: an adapter below this is "not supported" before any device is created (the rest of `LIMITS` is reported, not enforced). */
export const REQUIRED_LIMITS: Readonly<Record<string, number>> = {
  maxStorageBuffersPerShaderStage: 10,
  maxStorageBufferBindingSize: 134217728,
};

/** The same feature names three.js requests (it asks for every supported one); 'core-features-and-limits' keeps it out of compat mode. */
const FEATURES = [
  'core-features-and-limits',
  'depth-clip-control',
  'depth32float-stencil8',
  'texture-compression-bc',
  'texture-compression-etc2',
  'texture-compression-astc',
  'timestamp-query',
  'indirect-first-instance',
  'shader-f16',
  'rg11b10ufloat-renderable',
  'bgra8unorm-storage',
  'float32-filterable',
  'float32-blendable',
  'clip-distances',
  'dual-source-blending',
  'subgroups',
] as const;

export interface LimitRow {
  limit: string;
  adapter: number | null;
  requested: number | null;
  granted: number | null;
  estimatedMin: number;
  /** granted >= estimatedMin (a real limit the device did not grant at least that high is a likely blocker). */
  meetsEstimate: boolean;
}

export function requestedLimitsFor(adapter: GpuAdapterLike): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name] of LIMITS) {
    const v = adapter.limits[name];
    if (typeof v === 'number') out[name] = v;
  }
  return out;
}

export function limitRows(adapter: GpuAdapterLike, requested: Record<string, number>, device: GpuDeviceLike | null): LimitRow[] {
  return LIMITS.map(([limit, estimatedMin]) => {
    const adapterValue = typeof adapter.limits[limit] === 'number' ? adapter.limits[limit]! : null;
    const granted = device && typeof device.limits[limit] === 'number' ? device.limits[limit]! : null;
    return {
      limit,
      adapter: adapterValue,
      requested: requested[limit] ?? null,
      granted,
      estimatedMin,
      meetsEstimate: granted !== null && granted >= estimatedMin,
    };
  });
}

/** Why a device cannot render. Codes, not texts (the texts live in the UI). */
export const RENDER_CAPABILITY_REASONS = ['PHONE', 'NO_WEBGPU', 'NO_ADAPTER', 'LIMITS_TOO_LOW', 'DEVICE_FAILED', 'BACKEND_FALLBACK'] as const;
export type RenderCapabilityReason = (typeof RENDER_CAPABILITY_REASONS)[number];

export type RenderCapability = { ok: true } | { ok: false; reason: RenderCapabilityReason; detail?: string };

/** The short side (CSS px) below which a touch-only screen is a phone; tablets (>= 600) are not refused for their size. */
export const PHONE_SHORT_SIDE_PX = 600;

export interface PointerFacts {
  /** `(pointer: coarse)` matches: the primary pointer is a finger. */
  coarse: boolean;
  /** `(any-pointer: fine)` matches: a mouse, trackpad or pen is available too. */
  anyFine: boolean;
  /** min(screen.width, screen.height) in CSS px. */
  shortSide: number;
}

/** v1 refuses a phone: a finger-only device with a phone-sized screen. A tablet, or a touch laptop with a trackpad, is not refused for this. */
export const isPhoneLike = (facts: PointerFacts): boolean => facts.coarse && !facts.anyFine && facts.shortSide < PHONE_SHORT_SIDE_PX;

export interface CapabilityEnv {
  /** A phone-like device (`isPhoneLike`; v1: no render on a phone). */
  touch: boolean;
  /** The editor runs inside the app's WebView (the phone). */
  embedded: boolean;
  gpu: GpuLike | null;
}

/**
 * Stage 1 of the capability check, cheap and without any three.js: phone, `navigator.gpu`, an adapter, the adapter's limits against the
 * floor. The device itself is created (and the WebGPU backend verified) by the tracer chunk, which reports the remaining reasons
 * (`DEVICE_FAILED`, `BACKEND_FALLBACK`) the same way.
 */
export async function checkRenderCapability(env: CapabilityEnv): Promise<RenderCapability> {
  if (env.touch || env.embedded) return { ok: false, reason: 'PHONE' };
  if (!env.gpu) return { ok: false, reason: 'NO_WEBGPU' };
  let adapter: GpuAdapterLike | null;
  try {
    adapter = await env.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (error) {
    return { ok: false, reason: 'NO_ADAPTER', detail: error instanceof Error ? error.message : String(error) };
  }
  if (!adapter) return { ok: false, reason: 'NO_ADAPTER' };
  for (const [limit, floor] of Object.entries(REQUIRED_LIMITS)) {
    const value = adapter.limits[limit];
    if (typeof value === 'number' && value < floor) return { ok: false, reason: 'LIMITS_TOO_LOW', detail: `${limit} ${value} < ${floor}` };
  }
  return { ok: true };
}

export interface RequestedDevice {
  adapter: GpuAdapterLike;
  device: GpuDeviceLike;
  requested: Record<string, number>;
  features: string[];
}

export type RequestDeviceResult = { ok: true; value: RequestedDevice } | { ok: false; reason: 'NO_WEBGPU' | 'NO_ADAPTER' | 'DEVICE_FAILED'; detail?: string };

/** Our own device with the limits requested explicitly. Never throws; the reason is a code. */
export async function requestRenderDevice(gpu: GpuLike | null = getGpu()): Promise<RequestDeviceResult> {
  if (!gpu) return { ok: false, reason: 'NO_WEBGPU' };
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { ok: false, reason: 'NO_ADAPTER' };
    const requested = requestedLimitsFor(adapter);
    const features = FEATURES.filter((f) => adapter.features.has(f));
    const device = await adapter.requestDevice({ requiredFeatures: [...features], requiredLimits: requested });
    return { ok: true, value: { adapter, device, requested, features: [...features] } };
  } catch (error) {
    return { ok: false, reason: 'DEVICE_FAILED', detail: error instanceof Error ? error.message : String(error) };
  }
}
