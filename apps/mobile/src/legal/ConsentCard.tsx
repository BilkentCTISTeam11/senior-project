import { useState } from 'react';
import { Text } from 'react-native';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { ErrorText } from '../ui/ErrorText';
import { colors, spacing } from '../theme';
import { Button, Card, Checkbox } from '../ui';
import type { LegalText } from './documents';
import { Markdown } from './Markdown';

/**
 * OC-06 06b: a consent text with its checkbox and two equal choices: grant, or go on without. The words around the text
 * (labels) come from the caller's i18n; the text itself is the legal document, shown as it is hashed.
 */
export function ConsentCard({ text, labels, busy, error, onGrant, onDecline, testID = 'consent-card' }: {
  text: LegalText;
  labels: { checkbox: string; grant: string; decline: string; draft: string };
  busy: boolean;
  error: string | null;
  onGrant(): void;
  onDecline(): void;
  testID?: string;
}) {
  const [checked, setChecked] = useState(false);
  return <>
    <Card testID={testID} style={{ gap: spacing[3] }}>
      {text.draft && <Text testID={`${testID}-draft`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{labels.draft}</Text>}
      <Markdown markdown={text.markdown} testID={`${testID}-text`} />
      <Checkbox testID={`${testID}-checkbox`} label={labels.checkbox} checked={checked} disabled={busy} onChange={setChecked} />
    </Card>
    <ErrorText testID={`${testID}-error`} style={{ color: colors.danger }}>{error}</ErrorText>
    <Button testID={`${testID}-grant`} variant="secondary" accessibilityLabel={labels.grant} disabled={!checked} loading={busy} onPress={onGrant}>{labels.grant}</Button>
    <Button testID={`${testID}-decline`} variant="secondary" accessibilityLabel={labels.decline} disabled={busy} onPress={onDecline}>{labels.decline}</Button>
  </>;
}
