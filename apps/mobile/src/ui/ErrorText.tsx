import { Text, type TextProps } from 'react-native';
import { MAX_FONT_SCALE } from './fontScale';
import { useAnnouncement } from './announce';

/** Keep mounted while empty so Android observes the later live-region text update. */
export function ErrorText({ children, ...props }: Omit<TextProps, 'children'> & { children: string | null }) {
  useAnnouncement(children);
  return <Text accessibilityRole={children ? 'alert' : 'text'} accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE} {...props}>{children ?? ''}</Text>;
}
