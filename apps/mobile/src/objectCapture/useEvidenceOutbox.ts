import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { evidenceResult, flushEvidence, type EvidenceResult } from './evidenceUpload';

/**
 * Resumes waiting uploads while a screen is focused and whenever the app returns to the foreground (JS networking stops
 * while the app is suspended). With `assetId` it reports what became of that asset's frames.
 */
export function useEvidenceOutbox(assetId?: string): EvidenceResult | null {
  const [result, setResult] = useState<EvidenceResult | null>(assetId ? evidenceResult(assetId) : null);
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  useEffect(() => {
    if (!focused) return;
    let active = true;
    const flush = () => { void flushEvidence().then(() => { if (active && assetId) setResult(evidenceResult(assetId)); }); };
    flush();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') flush(); });
    return () => { active = false; subscription.remove(); };
  }, [assetId, focused]);
  return result;
}
