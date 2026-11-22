import { describe, expect, it } from 'vitest';
import { blenderGpuPrelude, parseBlenderGpuDevices, withBlenderGpu } from './gpu.js';

const script = "import bpy\nscene = bpy.context.scene\nscene.cycles.device = 'CPU'\n";

describe('Blender GPU prelude', () => {
  it('leaves the script untouched when BLENDER_GPU=off', () => {
    expect(withBlenderGpu(script, { mode: 'off', devices: ['OPTIX', 'CUDA'], minFreeMb: 2048 })).toBe(script);
  });

  it('puts the device choice in front of the script in auto mode', () => {
    const out = withBlenderGpu(script, { mode: 'auto', devices: ['OPTIX', 'CUDA'], minFreeMb: 2048 });
    expect(out.endsWith(script)).toBe(true);
    expect(out).toContain("order=('OPTIX', 'CUDA',), min_free_mb=2048");
    expect(out).toContain('_cycles.set_device_override(kind)');
    expect(out).toContain("print('KEYIF_BLENDER_DEVICE '");
    // Falls back to the CPU on any failure and cleans up after itself.
    expect(out).toContain('except Exception as error:');
    expect(out).toContain('del _keyif_blender_gpu');
  });

  it('honours the device order and threshold', () => {
    expect(blenderGpuPrelude({ devices: ['CUDA'], minFreeMb: 0 })).toContain("order=('CUDA',), min_free_mb=0");
  });

  it('rejects anything but OPTIX/CUDA and bad thresholds', () => {
    expect(() => blenderGpuPrelude({ devices: [], minFreeMb: 1 })).toThrow();
    expect(() => blenderGpuPrelude({ devices: ['CUDA'], minFreeMb: -1 })).toThrow();
    expect(() => blenderGpuPrelude({ devices: ['CUDA'], minFreeMb: 1.5 })).toThrow();
    expect(parseBlenderGpuDevices(' optix, CUDA ,cuda')).toEqual(['OPTIX', 'CUDA']);
    expect(() => parseBlenderGpuDevices('HIP')).toThrow(/OPTIX and\/or CUDA/);
    expect(() => parseBlenderGpuDevices("CUDA');import os#")).toThrow();
    expect(() => parseBlenderGpuDevices('')).toThrow();
  });
});
