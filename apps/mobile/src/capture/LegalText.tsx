import { Text, View } from 'react-native';
import type { Ref } from 'react';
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

export function LegalText({ markdown, language, headingRef }: { markdown: string; language?: string; headingRef?: Ref<Text> }) {
  return (
    <View style={{ gap: spacing[2] }}>
      {parseLegalMarkdown(markdown).map((block, index) => (
        <Text
          key={index}
          ref={block.kind === 'heading' ? headingRef : undefined}
          accessibilityRole={block.kind === 'heading' ? 'header' : undefined}
          accessibilityLanguage={language}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{
            color: block.kind === 'heading' ? colors.ink[950] : colors.ink[700],
            fontSize: block.kind === 'heading' ? typography.sizes[17] : typography.sizes[14],
            fontWeight: block.kind === 'heading' ? typography.weights.semibold : undefined,
            marginLeft: block.kind === 'bullet' ? spacing[3] * (block.level + 1) : 0,
          }}
        >
          {block.kind === 'bullet' ? (block.level ? '– ' : '• ') : ''}{inline(block.text)}
        </Text>
      ))}
    </View>
  );
}
