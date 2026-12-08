import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { ReduceMotion, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { displayListingTitle } from '../lib/format';
import { usePickMate } from '../store/PickMateStore';
import { useDesign } from '../theme';
import { Icon } from './design/Icon';
import { MotionPressable, motion } from './design/Motion';
import { PickiConversation } from './PickiConversation';
import { ProductVisual } from './ProductVisual';

export function AskPickiHost() {
  const { closeQuickTake, pickiOpen, pickiWorkspaceActive, pickiSheetContext } = usePickMate();
  if (!pickiOpen || (pickiWorkspaceActive && !pickiSheetContext)) return null;
  return <AskPickiSheet key={pickiSheetContext?.key ?? 'general'} onClose={closeQuickTake} />;
}

function AskPickiSheet({ onClose }: { onClose: () => void }) {
  const { colors, reduceMotion } = useDesign();
  const insets = useSafeAreaInsets();
  const { pickiSheetContext, pickiProductId, getProduct, ensureProduct } = usePickMate();
  const productId = pickiSheetContext ? pickiSheetContext.productId : pickiProductId;
  const product = productId ? getProduct(productId) : undefined;
  const purchase = pickiSheetContext?.purchase;
  const title = purchase?.title || (product ? displayListingTitle(product) : '');
  const [viewport, setViewport] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const height = useSharedValue(0);
  const start = useSharedValue(0);
  const initialized = useRef(false);
  const closing = useRef(false);
  const requestedProduct = useRef<string>();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const collapsedHeight = Math.min(viewport, Math.max(350, Math.round(viewport * 0.55)));
  const avoidKeyboard = Platform.OS === 'ios';

  const finishClose = useCallback(() => closeRef.current(), []);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    Keyboard.dismiss();
    if (reduceMotion) finishClose();
    else height.value = withTiming(0, { duration: motion.micro, reduceMotion: ReduceMotion.System }, (finished) => {
      if (finished) runOnJS(finishClose)();
    });
  }, [finishClose, height, reduceMotion]);

  useEffect(() => {
    if (product || !productId || requestedProduct.current === productId) return;
    requestedProduct.current = productId;
    void ensureProduct(productId);
  }, [ensureProduct, product, productId]);

  useEffect(() => {
    if (!viewport || closing.current) return;
    const next = expanded ? viewport : collapsedHeight;
    if (reduceMotion) height.value = next;
    else {
      if (!initialized.current) height.value = Math.max(0, next - 110);
      height.value = withSpring(next, { ...motion.spring, overshootClamping: true, reduceMotion: ReduceMotion.System });
    }
    initialized.current = true;
  }, [collapsedHeight, expanded, height, reduceMotion, viewport]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
      window.addEventListener('keydown', escape);
      return () => window.removeEventListener('keydown', escape);
    }
    const back = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => back.remove();
  }, [close]);

  const drag = useMemo(() => Gesture.Pan().activeOffsetY([-8, 8]).failOffsetX([-20, 20])
    .onStart(() => { start.value = height.value; })
    .onUpdate(({ translationY }) => {
      if (!reduceMotion) height.value = Math.min(viewport, Math.max(160, start.value - translationY));
    })
    .onFinalize(({ translationY, velocityY }, completed) => {
      const projected = translationY + velocityY * 0.12;
      if (completed && projected > 75 && !expanded) {
        runOnJS(close)();
        return;
      }
      const nextExpanded = completed && Math.abs(projected) > 34 ? projected < 0 : expanded;
      if (nextExpanded !== expanded) runOnJS(setExpanded)(nextExpanded);
      else height.value = reduceMotion ? (expanded ? viewport : collapsedHeight)
        : withSpring(expanded ? viewport : collapsedHeight, { ...motion.spring, reduceMotion: ReduceMotion.System });
    }), [close, collapsedHeight, expanded, height, reduceMotion, start, viewport]);
  const size = useAnimatedStyle(() => ({ height: height.value }));

  return <KeyboardAvoidingView behavior={avoidKeyboard ? 'padding' : undefined} style={styles.overlay}>
    <View style={styles.viewport} onLayout={(event) => setViewport(event.nativeEvent.layout.height)}>
      <Pressable accessible={false} style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]} onPress={close} />
      <Animated.View accessibilityViewIsModal
        style={[styles.sheet, size, { backgroundColor: colors.surface }, expanded && { paddingTop: insets.top, borderRadius: 0 }]}>
        <GestureDetector gesture={drag}>
          <View collapsable={false} style={styles.gripHit}>
            <View style={[styles.grip, { backgroundColor: colors.borderStrong }]} />
          </View>
        </GestureDetector>
        <View style={styles.header}>
          <Icon name="picki" size={31} />
          <Text accessibilityRole="header" style={[styles.title, { color: colors.textStrong }]}>Ask Picki</Text>
          <MotionPressable testID="ask-picki-expand" accessibilityRole="button" accessibilityLabel={expanded ? 'Collapse conversation' : 'Expand to full screen'}
            accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={styles.button}>
            <Icon name={expanded ? 'contract-outline' : 'expand-outline'} size={21} />
          </MotionPressable>
          <MotionPressable testID="ask-picki-close" accessibilityRole="button" accessibilityLabel="Close Picki" onPress={close} style={styles.button}>
            <Icon name="close" size={22} />
          </MotionPressable>
        </View>
        {Boolean(title) && <View style={[styles.context, { borderColor: colors.border }]}>
          {product ? <ProductVisual product={product} size={39} compact /> : <Icon name="care" size={24} />}
          <Text style={[styles.contextTitle, { color: colors.textStrong }]} numberOfLines={2}>{title}</Text>
        </View>}
        <View style={[styles.conversation, { paddingBottom: Math.max(0, insets.bottom - 9) }]}>
          <PickiConversation sheet onClose={close} />
        </View>
      </Animated.View>
    </View>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 2000, elevation: 2000 },
  viewport: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: 680, maxHeight: '100%', borderTopLeftRadius: 26, borderTopRightRadius: 26, overflow: 'hidden' },
  gripHit: { height: 28, justifyContent: 'center', alignItems: 'center' },
  grip: { height: 4, width: 32, borderRadius: 2 },
  header: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: 15, paddingRight: 5 },
  title: { flex: 1, fontSize: 19, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4 },
  context: { marginHorizontal: 15, paddingVertical: 8, gap: 10, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  contextTitle: { flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '600' },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  conversation: { flex: 1, minHeight: 0 },
});
