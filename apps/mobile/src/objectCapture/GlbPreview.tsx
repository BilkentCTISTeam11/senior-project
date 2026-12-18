import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PanResponder, Text, View } from 'react-native';
import Svg, { Polygon } from 'react-native-svg';
import { colors, spacing } from '../theme';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { GlbError, parseGlb, projectMesh, type GlbMesh } from './glbMesh';

/**
 * OC-12 "Modeli döndür" (§22.3 W1.4; was "Gerçek ölçekte önizle"): the fitted model, flat-shaded, turned with a finger,
 * with its size in cm. A GLB that does not read (invalid, empty, too large) shows one error line instead (testID `glb-preview-error`), never a crash. Its
 * sentences are under `objectCapture.skeleton.previewView` (held with the card's).
 */
const START = { yaw: Math.PI / 6, pitch: -Math.PI / 9 };

export function GlbPreview({ glb, side = 300 }: { glb: Uint8Array; side?: number }) {
  const { t } = useTranslation();
  const parsed = useMemo((): { mesh: GlbMesh } | { error: GlbError['code'] } => {
    try { return { mesh: parseGlb(glb) }; } catch (error) { return { error: error instanceof GlbError ? error.code : 'INVALID' }; }
  }, [glb]);
  const [angles, setAngles] = useState(START);
  // Created once; the drag's base angles live in its closure (no ref read during render).
  const [responder] = useState(() => {
    let base = START;
    let current = START;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => { base = current; },
      onPanResponderMove: (_event, gesture) => {
        current = { yaw: base.yaw + gesture.dx / 120, pitch: Math.max(-1.2, Math.min(1.2, base.pitch + gesture.dy / 120)) };
        setAngles(current);
      },
    });
  });
  if ('error' in parsed) {
    return <Text testID="glb-preview-error" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>
      {t(`objectCapture.skeleton.previewView.error.${parsed.error}`)}</Text>;
  }
  const polygons = projectMesh(parsed.mesh, angles.yaw, angles.pitch, side);
  const cm = (m: number) => (Math.round(m * 1000) / 10).toFixed(1);
  return <View testID="glb-preview" style={{ gap: spacing[2], alignItems: 'center' }}>
    <View {...responder.panHandlers} accessibilityLabel={t('objectCapture.skeleton.previewView.turn')}>
      <Svg testID="glb-preview-canvas" width={side} height={side}>
        {polygons.map((p, i) => <Polygon key={i} points={p.points} fill={p.fill} />)}
      </Svg>
    </View>
    <Text testID="glb-preview-size" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
      {t('objectCapture.skeleton.previewView.size', { width: cm(parsed.mesh.size.width), depth: cm(parsed.mesh.size.depth), height: cm(parsed.mesh.size.height) })}
    </Text>
  </View>;
}
