// Browsers zoom text on their own, and react-native-web has no `react-native/Libraries/Text/Text` to patch.
export const MAX_FONT_SCALE = 1.6;
export function capFontScale() {}
