import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type CapabilityClass = 'A' | 'B' | 'C';

type CapabilityModule = { getCapabilityClass: () => CapabilityClass };

export function resolveCapabilityClass(platform: string, module: CapabilityModule | null): CapabilityClass {
  if (platform === 'web') return 'C';
  try {
    const value = module?.getCapabilityClass();
    return value === 'A' || value === 'B' ? value : 'B';
  } catch { return 'B'; }
}

function readAtStartup(): CapabilityClass {
  try {
    return resolveCapabilityClass(Platform.OS, Platform.OS === 'web' ? null
      : requireOptionalNativeModule<CapabilityModule>('KeyifCapabilities'));
  } catch { return Platform.OS === 'web' ? 'C' : 'B'; }
}

export const capabilityClass = readAtStartup();
export const getCapabilityClass = (): CapabilityClass => capabilityClass;
