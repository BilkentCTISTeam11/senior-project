import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';
import { colors, radii, shadows, spacing, typography } from '../theme';
import { announce } from './announce';

interface ToastItem { id: number; message: string }
interface ToastState { items: ToastItem[]; show: (message: string) => void; dismiss: (id: number) => void }
let nextId = 0;
export const useToastStore = create<ToastState>((set) => ({
  items: [],
  show: (message) => {
    announce(message);
    const id = ++nextId;
    set((state) => ({ items: [...state.items, { id, message }] }));
    setTimeout(() => set((state) => ({ items: state.items.filter((item) => item.id !== id) })), 1800);
  },
  dismiss: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) })),
}));
export const toast = { show: (message: string) => useToastStore.getState().show(message) };
export function ToastViewport() {
  const items = useToastStore((state) => state.items);
  const insets = useSafeAreaInsets();
  return <View testID="toast-live-region" accessible accessibilityRole={items.length ? 'alert' : 'none'} accessibilityLiveRegion="assertive" accessibilityLabel={items.map((item) => item.message).join('. ')} pointerEvents="none" style={{ position: 'absolute', left: spacing[4], right: spacing[4], bottom: insets.bottom + 76, alignItems: 'center', gap: spacing[2] }}>{items.map((item) => <View key={item.id} style={{ paddingHorizontal: spacing[4], paddingVertical: spacing[2], borderRadius: radii.pill, backgroundColor: colors.ink[950], ...shadows.floating }}><Text accessible={false} style={{ color: colors.ink[50], fontSize: typography.sizes[14], fontWeight: typography.weights.medium }}>{item.message}</Text></View>)}</View>;
}
