import { Text, View } from 'react-native';
import type { ReactNode, Ref } from 'react';
import { colors, spacing, typography } from '../theme';
import { MAX_FONT_SCALE } from '../ui/fontScale';

/**
 * M9-3c: renders a legal text exactly as the `@keyif/legal` Markdown has it: `# heading`, paragraphs, `- ` bullets (two spaces per
 * level) and `**bold**`. Anything else is shown as plain text. One `Text` per block, so VoiceOver reads the text in order.
 */
type Block = { kind: 'heading' | 'paragraph' | 'bullet'; level: number; text: string };

export function parseLegalMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  for (const line of markdown.split('\n')) {
    if (!line.trim()) continue;
    const heading = /^#\s+(.*)$/.exec(line);
    const bullet = /^(\s*)-\s+(.*)$/.exec(line);
    if (heading) blocks.push({ kind: 'heading', level: 0, text: heading[1]!.trim() });
    else if (bullet) blocks.push({ kind: 'bullet', level: Math.floor(bullet[1]!.length / 2), text: bullet[2]!.trim() });
    else blocks.push({ kind: 'paragraph', level: 0, text: line.trim() });
  }
  return blocks;
}

function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part, index) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4
      ? <Text key={index} style={{ fontWeight: typography.weights.semibold }}>{part.slice(2, -2)}</Text>
      : part);
}

/** A bullet: the marker is hidden from the screen reader (it would read "bullet"), wrapped lines hang under the text. */
export function Bullet({ children, level = 0, language }: { children: ReactNode; level?: number; language?: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: spacing[2], marginLeft: spacing[3] * level }}>
      <Text accessible={false} importantForAccessibility="no" style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{level ? '–' : '•'}</Text>
      <Text accessibilityLanguage={language} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[700], fontSize: typography.sizes[14] }}>{children}</Text>
    </View>
  );
}

export function LegalText({ markdown, language, headingRef }: { markdown: string; language?: string; headingRef?: Ref<Text> }) {
  const blocks = parseLegalMarkdown(markdown);
  const firstHeading = blocks.findIndex((block) => block.kind === 'heading');
  return (
    <View style={{ gap: spacing[2] }}>
      {blocks.map((block, index) => block.kind === 'bullet' ? <Bullet key={index} level={block.level} language={language}>{inline(block.text)}</Bullet> : (
        <Text
          key={index}
          ref={index === firstHeading ? headingRef : undefined}
          accessibilityRole={block.kind === 'heading' ? 'header' : undefined}
          accessibilityLanguage={language}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{
            color: block.kind === 'heading' ? colors.ink[950] : colors.ink[700],
            fontSize: block.kind === 'heading' ? typography.sizes[17] : typography.sizes[14],
            fontWeight: block.kind === 'heading' ? typography.weights.semibold : undefined,
          }}
        >
          {inline(block.text)}
        </Text>
      ))}
    </View>
  );
}
