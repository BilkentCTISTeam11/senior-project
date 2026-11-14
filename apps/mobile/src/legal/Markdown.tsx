import { Text, View } from 'react-native';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors, spacing, typography } from '../theme';
import { markdownBlocks, type MarkdownSpan } from './markdownBlocks';

function Spans({ spans }: { spans: MarkdownSpan[] }) {
  return <>{spans.map((span, index) => span.bold || span.code
    ? <Text key={index} style={{ fontWeight: typography.weights.semibold }}>{span.text}</Text>
    : span.text)}</>;
}

/** Renders a legal document (see markdownBlocks.ts for what is understood). */
export function Markdown({ markdown, testID }: { markdown: string; testID?: string }) {
  return <View testID={testID} style={{ gap: spacing[2] }}>
    {markdownBlocks(markdown).map((block, index) => block.kind === 'heading'
      ? <Text key={index} accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: colors.ink[950], fontSize: block.level === 1 ? typography.sizes[18] : typography.sizes[15], fontWeight: typography.weights.semibold }}>
          <Spans spans={block.spans} />
        </Text>
      : block.kind === 'item'
        ? <View key={index} style={{ flexDirection: 'row', gap: spacing[2], paddingLeft: block.depth * spacing[4] }}>
            <Text accessible={false} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>•</Text>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[700], fontSize: typography.sizes[14] }}><Spans spans={block.spans} /></Text>
          </View>
        : <Text key={index} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}><Spans spans={block.spans} /></Text>)}
  </View>;
}
