import { describe, expect, it, vi } from 'vitest';
import { checkRenderCapability, isPhoneLike, type GpuAdapterLike, type GpuLike, requestRenderDevice, RENDER_CAPABILITY_REASONS } from './gpuCapability';

const adapter = (limits: Record<string, number> = {}): GpuAdapterLike => ({
  features: new Set(['core-features-and-limits']),
  limits: { maxStorageBuffersPerShaderStage: 10, maxStorageBufferBindingSize: 268435456, ...limits },
  requestDevice: vi.fn(async () => ({
    limits: {},
    features: new Set<string>(),
    lost: new Promise<never>(() => {}),
    queue: { onSubmittedWorkDone: async () => {} },
    destroy: () => {},
    addEventListener: () => {},
  })),
});
const gpuOf = (a: GpuAdapterLike | null): GpuLike => ({ requestAdapter: async () => a });
const desktop = { touch: false, embedded: false };

describe('render capability (stage 1)', () => {
  it('a desktop with an adapter above the limits floor is supported', async () => {
    expect(await checkRenderCapability({ ...desktop, gpu: gpuOf(adapter()) })).toEqual({ ok: true });
  });

  it('a phone (touch-first or the app WebView) is refused first, even with WebGPU', async () => {
    expect(await checkRenderCapability({ touch: true, embedded: false, gpu: gpuOf(adapter()) })).toEqual({ ok: false, reason: 'PHONE' });
    expect(await checkRenderCapability({ touch: false, embedded: true, gpu: gpuOf(adapter()) })).toEqual({ ok: false, reason: 'PHONE' });
  });

  it('no navigator.gpu is NO_WEBGPU', async () => {
    expect(await checkRenderCapability({ ...desktop, gpu: null })).toEqual({ ok: false, reason: 'NO_WEBGPU' });
  });

  it('a null adapter, or a throwing request, is NO_ADAPTER', async () => {
    expect(await checkRenderCapability({ ...desktop, gpu: gpuOf(null) })).toEqual({ ok: false, reason: 'NO_ADAPTER' });
    const throwing: GpuLike = { requestAdapter: async () => Promise.reject(new Error('blocked')) };
    expect(await checkRenderCapability({ ...desktop, gpu: throwing })).toEqual({ ok: false, reason: 'NO_ADAPTER', detail: 'blocked' });
  });

  it('an adapter below the storage-buffer floor is LIMITS_TOO_LOW', async () => {
    const result = await checkRenderCapability({ ...desktop, gpu: gpuOf(adapter({ maxStorageBuffersPerShaderStage: 8 })) });
    expect(result).toMatchObject({ ok: false, reason: 'LIMITS_TOO_LOW' });
  });

  it('every reason has a code the UI can translate', () => {
    expect([...RENDER_CAPABILITY_REASONS].sort()).toEqual(['BACKEND_FALLBACK', 'DEVICE_FAILED', 'LIMITS_TOO_LOW', 'NO_ADAPTER', 'NO_WEBGPU', 'PHONE']);
  });
});

describe('render device request (stage 2, inside the tracer chunk)', () => {
  it('asks for the adapter\'s own limits, not the defaults', async () => {
    const a = adapter();
    const result = await requestRenderDevice(gpuOf(a));
    expect(result.ok).toBe(true);
    const descriptor = (a.requestDevice as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { requiredLimits: Record<string, number> };
    expect(descriptor.requiredLimits.maxStorageBuffersPerShaderStage).toBe(10);
    expect(descriptor.requiredLimits.maxStorageBufferBindingSize).toBe(268435456);
  });

  it('reports codes and never throws', async () => {
    expect(await requestRenderDevice(null)).toEqual({ ok: false, reason: 'NO_WEBGPU' });
    expect(await requestRenderDevice(gpuOf(null))).toEqual({ ok: false, reason: 'NO_ADAPTER' });
    const refusing = adapter();
    refusing.requestDevice = async () => Promise.reject(new Error('device refused'));
    expect(await requestRenderDevice(gpuOf(refusing))).toEqual({ ok: false, reason: 'DEVICE_FAILED', detail: 'device refused' });
  });
});

describe('phone detection', () => {
  it('a finger-only device with a phone-sized screen is a phone', () => {
    expect(isPhoneLike({ coarse: true, anyFine: false, shortSide: 390 })).toBe(true);
  });
  it('a tablet (finger-only but 744 px or more) is not refused for being touch', () => {
    expect(isPhoneLike({ coarse: true, anyFine: false, shortSide: 744 })).toBe(false);
  });
  it('a touch laptop (a fine pointer exists) and a plain desktop are not phones', () => {
    expect(isPhoneLike({ coarse: true, anyFine: true, shortSide: 390 })).toBe(false);
    expect(isPhoneLike({ coarse: false, anyFine: true, shortSide: 900 })).toBe(false);
  });
});
