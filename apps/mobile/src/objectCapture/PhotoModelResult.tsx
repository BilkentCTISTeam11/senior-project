import { Image } from 'expo-image';
import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';
import i18n from '../i18n';
import { useSession } from '../auth/session';
import { colors, spacing } from '../theme';
import { Button, Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { isPollingStatus, newestRenderUrl, type PhotoModelRun } from './photoModel.api';
import { BUILD_FAILURE_SENTENCE_RELEASED, CONFIGURATION_REASON_SENTENCE_RELEASED, DETAILED_ENGINE_SENTENCES_RELEASED, VENDOR_CREDIT_SENTENCES_RELEASED } from './unreadSentences';

/** The panel page where the vendor reviews and accepts the model (web `router.tsx`; every accept needs the size tick). */
export const photoModelPanelPath = (productId: string): string => `/vendor/products/${encodeURIComponent(productId)}/photo-model`;

const RENDER_PX = 240;

/**
 * OC-36: under a run being made: it goes on without the app. A DETAILED run also says how long it usually takes, once the
 * owner has read that sentence (`VENDOR_CREDIT_SENTENCES_RELEASED`). Null for a run that is not being made.
 */
export function photoModelWaitLine(run: PhotoModelRun | null, t: TFunction, released: boolean = VENDOR_CREDIT_SENTENCES_RELEASED): string | null {
  if (!run || run.inReview || !isPollingStatus({ run })) return null;
  return t(released && run.engine === 'DETAILED' && run.status === 'WORKING' ? 'objectCapture.photoModel.wait.running' : 'objectCapture.result.keepGoing');
}

/** The run's reason line: its own sentence when this build has one, else the unknown one; null without a reason. */
export function photoModelReasonLine(run: PhotoModelRun, t: TFunction, released = {
  buildFailure: BUILD_FAILURE_SENTENCE_RELEASED, configuration: CONFIGURATION_REASON_SENTENCE_RELEASED,
}): string | null {
  if (!run.reason) return null;
  // OC-27: a configuration fault only as the API marks it (test stacks), never inferred from the reason; and the build
  // failure's sentence that does not name the photos. Each once the owner has read it.
  if (run.failureClass === 'CONFIGURATION' && released.configuration) return t('objectCapture.photoModel.run.buildFailure.configuration');
  if (run.reason === 'COULD_NOT_BUILD' && released.buildFailure) return t('objectCapture.photoModel.run.buildFailure.couldNotBuild');
  const key = `objectCapture.photoModel.run.reason.${run.reason}`;
  return i18n.exists(key) ? t(key) : t('objectCapture.photoModel.run.reason.unknown');
}

/**
 * OC-15 P2 §6.3: what the vendor reads of a run, as lines: the model in review first (it stops every change); a working
 * run its step (PREPARING until the server names one); WAITING_BUDGET, WAITING_ANSWER, READY its status; an ended run
 * its status and its reason. ACCEPTED reads as in review (the copy is on its way to the team). OC-17 B3 (spec §9): a
 * working DETAILED run reads `working.detailed` instead of its step (once its sentences are released).
 */
export function photoModelRunLines(run: PhotoModelRun | null, t: TFunction): string[] {
  if (!run) return [];
  if (run.inReview || run.status === 'ACCEPTED') return [t('objectCapture.photoModel.run.inReview')];
  if (run.status === 'WORKING') {
    if (run.engine === 'DETAILED' && DETAILED_ENGINE_SENTENCES_RELEASED) return [t('objectCapture.photoModel.working.detailed')];
    return [t(`objectCapture.photoModel.run.step.${run.step ?? 'PREPARING'}`)];
  }
  const status = t(`objectCapture.photoModel.run.${run.status}`);
  if (run.status === 'FAILED' || run.status === 'CANCELLED' || run.status === 'EXPIRED') {
    const reason = photoModelReasonLine(run, t);
    return reason ? [status, reason] : [status];
  }
  return [status];
}

/** READY or WAITING_ANSWER (and not in review): the render and the hand-off to the panel page (§6.4, §6.5). */
export const photoModelHandOff = (run: PhotoModelRun | null): boolean =>
  !!run && !run.inReview && (run.status === 'READY' || run.status === 'WAITING_ANSWER');

/**
 * OC-15 P2 §6.3-6.5: the result section. The run's lines; while it is being made the wait line (OC-36); after 15 minutes of
 * work (30 for a DETAILED run) also "Yenile";
 * READY/WAITING_ANSWER: the newest version's front render (the API's route, with the session's token as an Authorization
 * header, kept in memory only) and "Modeli incele ve kabul et", which opens the panel page (the accept always happens
 * there: §1, SIZE_UNCHECKED). OC-16b §4.4: a FAILED run with `onRetry` gets "Tekrar dene".
 */
export function PhotoModelResult({ run, timedOut, onRefresh, onOpen, onRetry }: {
  run: PhotoModelRun | null; timedOut: boolean; onRefresh: () => void; onOpen: () => void; onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const handOff = photoModelHandOff(run);
  const wait = photoModelWaitLine(run, t);
  const render = handOff ? newestRenderUrl(run) : null;
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    if (!render) return;
    let live = true;
    void Promise.resolve(useSession.getState().getValidAccessToken()).then((value) => { if (live) setToken(value ?? null); }, () => undefined);
    return () => { live = false; };
  }, [render]);
  return <Card testID="photo-model-result" style={{ gap: spacing[3] }}>
    {photoModelRunLines(run, t).map((line) => <Text key={line} testID="photo-model-line" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{line}</Text>)}
    {(wait || timedOut) && <Text testID="photo-model-keep-going" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
      {wait ?? t('objectCapture.result.keepGoing')}</Text>}
    {timedOut && <>
      <Button testID="photo-model-refresh" variant="secondary" accessibilityLabel={t('objectCapture.result.refresh')} onPress={onRefresh}>{t('objectCapture.result.refresh')}</Button>
    </>}
    {render && token && <Image testID="photo-model-render" source={{ uri: render, headers: { Authorization: `Bearer ${token}` } }} cachePolicy="memory"
      contentFit="contain" accessible={false} style={{ width: RENDER_PX, height: RENDER_PX, alignSelf: 'center' }} />}
    {run?.status === 'FAILED' && onRetry && <Button testID="photo-model-retry" variant="secondary" accessibilityLabel={t('objectCapture.guided.retry')}
      onPress={onRetry}>{t('objectCapture.guided.retry')}</Button>}
    {handOff && <Button testID="photo-model-open" accessibilityLabel={t('objectCapture.result.open')} onPress={onOpen}>{t('objectCapture.result.open')}</Button>}
  </Card>;
}
