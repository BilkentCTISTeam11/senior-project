/**
 * 8i-1a spike: WebGPU device request with explicit limits. No three.js imports here, so the main page chunk can use it for the
 * capability step without pulling in the tracer chunk.
 *
 * Why this exists: WebGPURenderer asks for a 'compatibility' adapter and an EMPTY requiredLimits unless it is handed a device, and
 * three-gpu-pathtracer requests nothing itself, so on a stock device the tracer's kernels (many storage buffers per stage) would run
 * against the spec defaults. We create the device ourselves, ask for what the adapter offers on the limits below, and report asked vs
 * granted. The `estimatedMin` column is OUR estimate of what the wavefront kernels need (the library documents no minimum); the
 * decisive evidence is whether the first trace compiles without a validation error.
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
  addEventListener(type: 'uncapturederror', listener: (event: { error?: { message?: string } }) => void): void;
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

export async function requestSpikeDevice(): Promise<{ adapter: GpuAdapterLike; device: GpuDeviceLike; requested: Record<string, number>; features: string[] }> {
  const gpu = getGpu();
  if (!gpu) throw new Error('navigator.gpu is not available');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('navigator.gpu.requestAdapter() returned null');
  const requested = requestedLimitsFor(adapter);
  const features = FEATURES.filter((f) => adapter.features.has(f));
  const device = await adapter.requestDevice({ requiredFeatures: [...features], requiredLimits: requested });
  return { adapter, device, requested, features: [...features] };
}
