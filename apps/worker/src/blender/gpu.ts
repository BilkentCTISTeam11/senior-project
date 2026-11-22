/**
 * Cycles on the GPU (BLENDER_GPU). The `blender` service gets the host's NVIDIA GPU through CDI
 * (infra/docker-compose.prod.yml); the worker decides per job whether a Cycles render uses it, by putting a short
 * prelude in front of the render script. The runner and its sandbox stay as they are (OC-02): Blender still starts
 * with --factory-startup and an environment built from scratch, so nothing here can come from that environment.
 *
 * The prelude picks the first available device of BLENDER_GPU_DEVICES (OPTIX, then CUDA) when the GPU has at least
 * BLENDER_GPU_MIN_FREE_MB free, and otherwise leaves Cycles on the CPU: no device node, no driver library, too little
 * free memory (the GPU is shared with the LLM server), or an older Blender. `_cycles.set_device_override` is kept by
 * Cycles across the `read_factory_settings()` the render scripts call and wins over their `scene.cycles.device = 'CPU'`.
 * The chosen device is printed as a `KEYIF_BLENDER_DEVICE {json}` line (the runner passes KEYIF_ lines back).
 */
export type BlenderGpuMode = 'auto' | 'off';
export const BLENDER_GPU_KINDS = ['OPTIX', 'CUDA'] as const;
export type BlenderGpuKind = (typeof BLENDER_GPU_KINDS)[number];

export interface BlenderGpuSettings {
  mode: BlenderGpuMode;
  devices: readonly BlenderGpuKind[];
  minFreeMb: number;
}

export function blenderGpuPrelude(settings: Pick<BlenderGpuSettings, 'devices' | 'minFreeMb'>): string {
  const devices = settings.devices.filter((d) => (BLENDER_GPU_KINDS as readonly string[]).includes(d));
  if (devices.length === 0) throw new Error('BLENDER_GPU_DEVICES must name OPTIX and/or CUDA');
  if (!Number.isInteger(settings.minFreeMb) || settings.minFreeMb < 0) throw new Error('BLENDER_GPU_MIN_FREE_MB must be a non-negative integer');
  const order = devices.map((d) => `'${d}'`).join(', ');
  return `# KEYIF Blender GPU prelude (BLENDER_GPU=auto): picks the Cycles device for this job, else the CPU.
def _keyif_blender_gpu(order=(${order},), min_free_mb=${settings.minFreeMb}):
    import ctypes, json
    info = {'device': 'CPU', 'reason': None, 'freeMb': None}
    try:
        import _cycles
        nvml = ctypes.CDLL('libnvidia-ml.so.1')
        class Mem(ctypes.Structure):
            _fields_ = [('total', ctypes.c_ulonglong), ('free', ctypes.c_ulonglong), ('used', ctypes.c_ulonglong)]
        handle, mem = ctypes.c_void_p(), Mem()
        if nvml.nvmlInit_v2() != 0 or nvml.nvmlDeviceGetHandleByIndex_v2(0, ctypes.byref(handle)) != 0 \\
                or nvml.nvmlDeviceGetMemoryInfo(handle, ctypes.byref(mem)) != 0:
            raise OSError('nvml query failed')
        nvml.nvmlShutdown()
        info['freeMb'] = mem.free // (1024 * 1024)
        if info['freeMb'] < min_free_mb:
            info['reason'] = 'low-vram'
        else:
            for kind in order:
                if any(d[1] == kind for d in _cycles.available_devices(kind)):
                    _cycles.set_device_override(kind)
                    info['device'] = kind
                    break
            else:
                info['reason'] = 'no-gpu-device'
    except Exception as error:
        info['reason'] = 'no-gpu: ' + type(error).__name__
    print('KEYIF_BLENDER_DEVICE ' + json.dumps(info), flush=True)
_keyif_blender_gpu()
del _keyif_blender_gpu
`;
}

/** The render script as the runner should get it: unchanged when the GPU is off. */
export function withBlenderGpu(script: string, settings: BlenderGpuSettings): string {
  return settings.mode === 'off' ? script : blenderGpuPrelude(settings) + script;
}

/** BLENDER_GPU_DEVICES: a comma-separated list such as "OPTIX,CUDA". */
export function parseBlenderGpuDevices(value: string): BlenderGpuKind[] {
  const kinds = value.split(',').map((v) => v.trim().toUpperCase()).filter(Boolean);
  const bad = kinds.filter((k) => !(BLENDER_GPU_KINDS as readonly string[]).includes(k));
  if (bad.length || kinds.length === 0) throw new Error(`BLENDER_GPU_DEVICES: expected OPTIX and/or CUDA, got "${value}"`);
  return [...new Set(kinds)] as BlenderGpuKind[];
}
