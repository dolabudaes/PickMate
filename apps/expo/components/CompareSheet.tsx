import { Icon as UiIcon } from './design/Icon';
import { BottomSheetBackdrop, BottomSheetModal, BottomSheetScrollView, type BottomSheetBackdropProps } from '@gorhom/bottom-sheet';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ReduceMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSendToPicki } from '../lib/sendToPicki';
import type { ComparisonRecord } from '../lib/shoppingTurn';
import { usePickMate } from '../store/PickMateStore';
import { radius, useDesign } from '../theme';
import { MotionPressable, Reveal, acknowledgeAction, motion } from './design/Motion';
import { PickiComparisonGrid } from './PickiComparisonGrid';
import { useResponsiveLayout } from './responsive';

export function CompareSheet() {
  const { activeComparison } = usePickMate();
  return activeComparison ? <ComparePresentation key={activeComparison.id} record={activeComparison} /> : null;
}

function ComparePresentation({ record }: { record: ComparisonRecord }) {
  const layout = useResponsiveLayout();
  const { colors, reduceMotion } = useDesign();
  const insets = useSafeAreaInsets();
  const { closeComparison, getProduct, keepComparisonPick, ensureProduct } = usePickMate();
  const sendToPicki = useSendToPicki();
  const closeRef = useRef(closeComparison);
  closeRef.current = closeComparison;
  const productRequests = useRef(new Set<string>());
  const modal = useRef<BottomSheetModal>(null);
  const native = Platform.OS !== 'web';
  const translate = useRef(new Animated.Value(0)).current;
  const snapPoints = useMemo(() => ['80%', '94%'], []);
  const [pending, setPending] = useState(false);
  const actionPending = useRef(false);
  const [error, setError] = useState('');
  const close = useCallback(() => closeRef.current(), []);
  const winner = record.explanation?.winnerProductId || record.winnerProductId;
  const take = record.explanation?.verdict || record.verdict || record.explanation?.summary;
  const diffs = record.explanation?.diffs || [];
  const rows = diffs.length ? diffs : [
    { label: 'Key feature', values: record.products.map((product) => product.feature || '') },
    { label: 'What to check', values: record.products.map((product) => product.caution || '') },
  ].filter((row) => row.values.some(Boolean));
  const columns = record.products.map((product) => ({
    productId: product.productId, title: product.title, price: product.referencePrice,
  }));

  useEffect(() => {
    for (const { productId } of record.products) {
      if (!getProduct(productId) && !productRequests.current.has(productId)) {
        productRequests.current.add(productId);
        void ensureProduct(productId);
      }
    }
  }, [ensureProduct, getProduct, record.products]);

  useEffect(() => {
    if (native) {
      modal.current?.present();
      const entry = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
      return () => entry.remove();
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [close, native]);

  const drag = useMemo(() => {
    function release() {
      if (reduceMotion) translate.setValue(0);
      else Animated.spring(translate, { toValue: 0, useNativeDriver: false, ...motion.spring }).start();
    }
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, gesture) => gesture.dy > 5 && Math.abs(gesture.dx) < gesture.dy,
      onPanResponderMove: (_, gesture) => translate.setValue(Math.max(0, gesture.dy)),
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy > 72 || (gesture.dy > 16 && gesture.vy > 0.75)) close();
        else release();
      },
      onPanResponderTerminate: release,
    });
  }, [close, translate, reduceMotion]);

  const backdrop = useCallback((props: BottomSheetBackdropProps) => (
    <BottomSheetBackdrop {...props} appearsOnIndex={0} disappearsOnIndex={-1} pressBehavior="close" />
  ), []);

  async function keepPick() {
    if (actionPending.current) return;
    actionPending.current = true;
    setPending(true);
    setError('');
    try {
      await keepComparisonPick();
      acknowledgeAction();
    } catch {
      setError('This pick could not be saved. Try again.');
    } finally {
      actionPending.current = false;
      setPending(false);
    }
  }

  const items = (
    <>
      {take ? <Text style={[styles.verdict, { color: colors.textStrong }]}>{take}</Text> : null}
      <PickiComparisonGrid columns={columns} rows={rows} winner={winner} getProduct={getProduct} onOpen={(id) => {
        close();
        router.push({ pathname: '/product/[id]', params: { id } });
      }} />
      {record.explanation?.limitation ? <Text style={[styles.note, { color: colors.textSecondary }]}>{record.explanation.limitation}</Text> : null}
      {record.explanation?.preferenceNote ? <Text style={[styles.note, { color: colors.textSecondary }]}>{record.explanation.preferenceNote}</Text> : null}
    </>
  );
  const header = (
    <View style={[styles.header, { borderColor: colors.border }]}>
      <View style={styles.headerCopy}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.textStrong }]}>Product comparison</Text>
        <Text style={[styles.note, { color: colors.textSecondary }]}>{columns.length} products</Text>
      </View>
      <MotionPressable accessibilityRole="button" accessibilityLabel="Close comparison" onPress={close} style={styles.close}>
        <UiIcon name="close" size={22} color={colors.textPrimary} />
      </MotionPressable>
    </View>
  );
  const actions = (
    <View style={[styles.footer, { borderColor: colors.border, paddingBottom: Math.max(10, insets.bottom) }]}>
      {error ? <Text accessibilityLiveRegion="polite" style={[styles.note, { color: colors.danger }]}>{error}</Text> : null}
      <View style={styles.actions}>
        {winner ? (
          <MotionPressable accessibilityRole="button" disabled={pending} onPress={() => { void keepPick(); }}
            style={[styles.button, { backgroundColor: colors.brand, opacity: pending ? 0.6 : 1 }]}>
            <Text style={[styles.buttonText, { color: colors.brandContrast }]}>{pending ? 'Saving…' : 'Keep this pick'}</Text>
          </MotionPressable>
        ) : null}
        <MotionPressable accessibilityRole="button" disabled={pending} onPress={() => {
          close();
          sendToPicki(record.products.map((item) => item.productId));
        }}
          style={[styles.button, { borderColor: colors.borderStrong, borderWidth: StyleSheet.hairlineWidth }]}>
          <Text style={[styles.buttonText, { color: colors.textStrong }]}>Send to Picki</Text>
        </MotionPressable>
      </View>
    </View>
  );

  if (native) {
    return (
      <BottomSheetModal ref={modal} snapPoints={snapPoints} enableDynamicSizing={false} onDismiss={close} enablePanDownToClose
        overrideReduceMotion={reduceMotion ? ReduceMotion.Always : ReduceMotion.System} backdropComponent={backdrop}
        backgroundStyle={{ backgroundColor: colors.surfaceRaised }} handleIndicatorStyle={{ backgroundColor: colors.textSoft }}
        topInset={insets.top}>
        {header}
        <BottomSheetScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {items}
        </BottomSheetScrollView>
        {actions}
      </BottomSheetModal>
    );
  }

  return (
    <View style={[styles.host, layout.isDesktop && styles.hostDesktop]} accessibilityViewIsModal>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]} onPress={close} accessibilityLabel="Close comparison backdrop" tabIndex={-1} />
      <Animated.View style={[styles.sheet, layout.isDesktop && styles.sheetDesktop, { backgroundColor: colors.surfaceRaised, transform: [{ translateY: translate }] }]}>
        <Reveal style={styles.webBody}>
          {!layout.isDesktop ? (
            <View {...drag.panHandlers} style={styles.grab}>
              <View style={[styles.grabLine, { backgroundColor: colors.borderStrong }]} />
            </View>
          ) : null}
          {header}
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {items}
          </ScrollView>
          {actions}
        </Reveal>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { ...StyleSheet.absoluteFillObject, zIndex: 2100, justifyContent: 'flex-end', alignItems: 'center' },
  hostDesktop: { justifyContent: 'center', padding: 20 },
  sheet: { width: '100%', maxHeight: '90%', borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, overflow: 'hidden' },
  sheetDesktop: { maxWidth: 812, borderRadius: radius.xl },
  webBody: { flexShrink: 1, minHeight: 0 },
  grab: { alignItems: 'center', justifyContent: 'center', height: 22, touchAction: 'none' },
  grabLine: { width: 36, height: 4, borderRadius: 3 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 7, gap: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  headerCopy: { flex: 1, gap: 2 },
  title: { fontSize: 20, lineHeight: 26, letterSpacing: -0.55, fontWeight: '700' },
  close: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  body: { padding: 16, gap: 13 },
  verdict: { fontSize: 15, lineHeight: 22 },
  note: { fontSize: 12, lineHeight: 17 },
  footer: { paddingHorizontal: 16, paddingTop: 9, gap: 7, borderTopWidth: StyleSheet.hairlineWidth },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, paddingHorizontal: 13, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 13, lineHeight: 18, fontWeight: '700' },
});
