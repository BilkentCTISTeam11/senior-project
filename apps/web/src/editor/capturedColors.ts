/** M8-08 hue/lightness names: meaningful labels instead of hex codes. */
export function capturedColorName(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    lightness = (max + min) / 2;
  if (lightness < 0.1) return 'black';
  if (lightness > 0.94) return 'white';
  if (max - min < 0.12) return lightness >= 0.65 ? 'lightGray' : 'gray';
  const d = max - min;
  const hue =
    ((max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
  const saturation = d / (1 - Math.abs(2 * lightness - 1));
  if (hue >= 15 && hue <= 65 && lightness < 0.5) return 'brown';
  if (hue >= 20 && hue <= 65 && lightness >= 0.65 && saturation <= 0.6) return 'beige';
  return hue < 15 || hue >= 345
    ? 'red'
    : hue < 45
      ? 'orange'
      : hue < 70
        ? 'yellow'
        : hue < 165
          ? 'green'
          : hue < 200
            ? 'cyan'
            : hue < 260
              ? 'blue'
              : hue < 300
                ? 'purple'
                : 'pink';
}
