import { Icon as UiIcon } from './design/Icon';
import { Portal } from '@gorhom/portal';
import { Image } from 'expo-image';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, findNodeHandle, FlatList, Keyboard, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Reanimated, { FadeIn, ReduceMotion, runOnJS, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { productDisplayImages, productGalleryImages } from '../lib/images';
import type { Product } from '../types';
import { radius, useDesign } from '../theme';
import type { PhotoFrame } from './design/ProductPhotoTransition';

const native = Platform.OS !== 'web';
const photoSpring = { damping: 25, stiffness: 300, reduceMotion: ReduceMotion.System };

export function ProductVisual({ product, compact = false, size, retail = false }: {
  product: Product; compact?: boolean; size?: number; retail?: boolean;
}) {
  const urls = useMemo(() => {
    const sources = productDisplayImages(product);
    return native && product.sourceFields?.schema === 'ecomagentbench_product_db' && sources[0]
      ? [`${sources[0]}?size=tile`, ...sources]
      : sources;
  }, [product]);
  return <ProductTilePhoto key={`${product.id}:${urls.join('|')}`} title={product.name} urls={urls} compact={compact} size={size} retail={retail} />;
}

function ProductTilePhoto({ title, urls, compact, size, retail }: {
  title: string; urls: string[]; compact: boolean; size?: number; retail: boolean;
}) {
  const { colors, mode } = useDesign();
  const [index, setIndex] = useState(0);
  const current = urls[index];
  const sized = size ? { width: size, height: size, minWidth: size, minHeight: size } : null;

  return <View style={[styles.root, compact && styles.compact, sized, current ? styles.photo : { backgroundColor: colors.surfaceMuted },
    retail && (compact ? styles.retailCompact : styles.retailPhoto)]}>
    {current ? <>
      <CachedPhoto key={current} uri={current} label={`${title} product image`}
        onError={() => setIndex((value) => value === index ? value + 1 : value)} />
      {retail && <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.paperTint, mode === 'dark' && styles.paperTintDark]} />}
    </> : <>
      <UiIcon name='image-outline' size={compact ? 19 : 29} color={colors.textSoft} />
      {!compact && <Text style={[styles.label, { color: colors.textSoft }]}>Image unavailable</Text>}
    </>}
  </View>;
}

function CachedPhoto({ uri, label, onError, priority, placeholder }: {
  uri: string;
  label?: string;
  onError: () => void;
  priority?: 'low' | 'normal' | 'high';
  placeholder?: string;
}) {
  const { colors, reduceMotion } = useDesign();
  const [loading, setLoading] = useState(true);
  return <View style={styles.image}>
    {loading && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.surfaceMuted }]} />}
    <Image source={uri} placeholder={placeholder} placeholderContentFit="contain" style={styles.image} contentFit="contain" cachePolicy="memory-disk" priority={priority}
      recyclingKey={uri} accessibilityLabel={label} accessible={Boolean(label)} transition={reduceMotion ? 0 : 135}
      onLoad={() => setLoading(false)} onError={onError} />
  </View>;
}

export function ProductGallery({ product, onPhotoLayout }: { product: Product; onPhotoLayout?: (frame: PhotoFrame) => void }) {
  const urls = useMemo(() => productGalleryImages(product), [product]);
  return <GalleryView key={`${product.id}:${urls.join('|')}`} urls={urls} onPhotoLayout={onPhotoLayout} />;
}

function GalleryView({ urls, onPhotoLayout }: { urls: string[]; onPhotoLayout?: (frame: PhotoFrame) => void }) {
  const photoStage = useRef<View>(null);
  const { colors, mode, reduceMotion } = useDesign();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [selected, setSelected] = useState(0);
  const [missing, setMissing] = useState<number[]>([]);
  const [viewer, setViewer] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [zoomRequest, requestZoom] = useState<{ scale: number }>();
  const opener = useRef<View>(null);
  const closeButton = useRef<View>(null);
  const dragged = useRef(new Animated.Value(0)).current;
  const galleryOffset = useSharedValue(0);
  const available = urls.map((_, index) => index).filter((index) => !missing.includes(index));
  const selectedIndex = available.includes(selected) ? selected : available[0];
  const cursor = available.indexOf(selectedIndex);
  const current = urls[selectedIndex];
  const count = available.length;
  const imageLabel = `Product image ${cursor + 1} of ${count}`;
  const size = Math.max(150, Math.min(width - 30, height - insets.top - insets.bottom - 143, 900));
  const reportMissing = (index: number) => setMissing((value) => value.includes(index) ? value : [...value, index]);

  function go(index: number) {
    const next = available[index];
    if (next === undefined) return;
    setSelected(next);
    setZoomed(false);
    requestZoom(undefined);
  }

  const navigation = useRef(go);
  navigation.current = go;
  const position = useRef(cursor);
  position.current = cursor;
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > 8 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.4,
    onPanResponderMove: (_, gesture) => {
      if (!reduceMotion) dragged.setValue(Math.max(-46, Math.min(46, gesture.dx / 3)));
    },
    onPanResponderRelease: (_, gesture) => {
      dragged.setValue(0);
      if (Math.abs(gesture.dx) >= 40) navigation.current(position.current + (gesture.dx > 0 ? -1 : 1));
    },
    onPanResponderTerminate: () => dragged.setValue(0),
  }), [dragged, reduceMotion]);
  const page = useCallback((direction: number) => navigation.current(position.current + direction), []);
  const swipe = useMemo(() => Gesture.Pan().enabled(count > 1).activeOffsetX([-13, 13]).failOffsetY([-12, 12])
    .onUpdate(({ translationX }) => { if (!reduceMotion) galleryOffset.value = Math.max(-42, Math.min(42, translationX / 3)); })
    .onEnd(({ translationX, velocityX }) => {
      if (Math.abs(translationX) > 42 || Math.abs(velocityX) > 640) runOnJS(page)(translationX > 0 ? -1 : 1);
    }).onFinalize(() => { galleryOffset.value = withSpring(0, photoSpring); }), [count, galleryOffset, page, reduceMotion]);
  const offsetStyle = useAnimatedStyle(() => ({ transform: [{ translateX: galleryOffset.value }] }));

  function focus(target: View | null) {
    if (Platform.OS === 'web') target?.focus();
    else {
      const nativeTag = findNodeHandle(target);
      if (nativeTag !== null) AccessibilityInfo.setAccessibilityFocus(nativeTag);
    }
  }

  const close = useCallback(() => {
    setViewer(false);
    setZoomed(false);
    requestZoom(undefined);
    requestAnimationFrame(() => focus(opener.current));
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || !viewer) return;
    const frame = requestAnimationFrame(() => focus(closeButton.current));
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => { cancelAnimationFrame(frame); back.remove(); };
  }, [close, viewer]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !viewer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
      if (event.key === 'ArrowLeft') { event.preventDefault(); navigation.current(position.current - 1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); navigation.current(position.current + 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, viewer]);

  const controls = (button: 'previous' | 'next') => (
    <Pressable accessibilityRole="button" accessibilityLabel={button === 'previous' ? 'Previous product image' : 'Next product image'}
      disabled={button === 'previous' ? cursor <= 0 : cursor >= count - 1}
      onPress={() => go(cursor + (button === 'previous' ? -1 : 1))}
      style={({ pressed }) => [styles.galleryButton, { backgroundColor: colors.surface, borderColor: colors.border,
        opacity: (button === 'previous' ? cursor <= 0 : cursor >= count - 1) ? 0.38 : pressed ? 0.7 : 1 }]}>
      <UiIcon name={button === 'previous' ? 'chevron-back' : 'chevron-forward'} size={20} color={colors.textStrong} />
    </Pressable>
  );
  const openerContent = current ? <Pressable ref={opener} accessibilityRole="button" accessibilityLabel={`Open ${imageLabel.toLowerCase()} in image viewer`}
    onPress={() => { Keyboard.dismiss(); setViewer(true); }} style={styles.stagePressable}>
    {native ? <Reanimated.View style={[styles.image, offsetStyle, onPhotoLayout && styles.transitionPlaceholder]}>
      <CachedPhoto key={current} uri={current} priority="high" placeholder={current.includes('/media/product/') ? `${current}?size=tile` : undefined}
        onError={() => reportMissing(selectedIndex)} />
    </Reanimated.View> : <Animated.View style={[styles.image, { transform: [{ translateX: dragged }] }]}>
      <CachedPhoto key={current} uri={current} priority="high" onError={() => reportMissing(selectedIndex)} />
    </Animated.View>}
    {native && <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.paperTint, mode === 'dark' && styles.paperTintDark]} />}
    {native && count > 1 && <View pointerEvents="none" style={[styles.indicator, { backgroundColor: colors.surface }]}>
      <Text style={[styles.label, { color: colors.textPrimary }]}>{cursor + 1} / {count}</Text>
    </View>}
    <View pointerEvents="none" style={[styles.expand, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <UiIcon name="expand-outline" size={18} color={colors.textStrong} />
    </View>
  </Pressable> : null;
  const stage = <View ref={photoStage} collapsable={false} style={[styles.stage, native && styles.nativeStage, styles.photo, { borderColor: colors.border }]}
    onLayout={onPhotoLayout ? () => photoStage.current?.measureInWindow((x, y, width, height) => onPhotoLayout({ x, y, width, height })) : undefined}
    {...(!native && count > 1 ? drag.panHandlers : {})}>{openerContent}</View>;

  const viewerContent = <View style={[styles.viewer, { backgroundColor: colors.background, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 9 }]} accessibilityViewIsModal importantForAccessibility="yes">
      <View style={styles.viewerHeader}>
        <Text accessibilityRole="header" style={[styles.viewerTitle, { color: colors.textStrong }]}>Product photos</Text>
        <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel="Close image viewer"
          onPress={close} style={[styles.galleryButton, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <UiIcon name="close" size={23} color={colors.textStrong} />
        </Pressable>
      </View>
      <View style={styles.viewerBody}>
        {current ? native ? <PhotoZoom key={current} source={current} size={size} zoomRequest={zoomRequest} onZoomChange={setZoomed}
          onPage={count > 1 ? page : undefined} label={imageLabel}
          onError={() => reportMissing(selectedIndex)} /> : <View style={[styles.zoomBox, styles.photo, { width: size, height: size }]}>
          <ScrollView key={`${current}:${zoomed}`} bounces={false} scrollEnabled={zoomed || Platform.OS === 'ios'}
            minimumZoomScale={1} maximumZoomScale={!zoomed && Platform.OS === 'ios' ? 3 : 1}
            pinchGestureEnabled={!zoomed} showsVerticalScrollIndicator={zoomed}>
            <ScrollView horizontal bounces={false} scrollEnabled={zoomed} showsHorizontalScrollIndicator={zoomed} nestedScrollEnabled>
              <Image source={current} style={{ width: size * (zoomed ? 2 : 1), height: size * (zoomed ? 2 : 1) }}
                contentFit="contain" cachePolicy="memory-disk" accessibilityLabel={imageLabel} onError={() => reportMissing(selectedIndex)} />
            </ScrollView>
          </ScrollView>
        </View> : <Text style={[styles.label, { color: colors.textSecondary }]}>Product photos unavailable</Text>}
      </View>
      {current ? <View style={styles.controls}>
        {count > 1 ? controls('previous') : null}
        <Text accessibilityLiveRegion="polite" style={[styles.label, { color: colors.textSecondary }]}>{imageLabel}</Text>
        {count > 1 ? controls('next') : null}
        <Pressable accessibilityRole="button" accessibilityLabel={zoomed ? 'Zoom out' : 'Zoom in'} onPress={() => {
          if (native) requestZoom({ scale: zoomed ? 1 : 2 });
          setZoomed(!zoomed);
        }}
          style={[styles.zoomButton, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <UiIcon name={zoomed ? 'remove' : 'add'} size={16} color={colors.textStrong} />
          <Text style={[styles.label, { color: colors.textStrong }]}>{zoomed ? 'Zoom out' : 'Zoom in'}</Text>
        </Pressable>
      </View> : null}
    </View>;

  return (
    <View style={styles.gallery}>
      {current ? (
        <>
          {native ? <GestureDetector gesture={swipe}>{stage}</GestureDetector> : stage}
          {count > 1 ? (
            <>
              {!native && <View style={styles.controls}>
                {controls('previous')}
                <Text accessibilityLiveRegion="polite" style={[styles.label, { color: colors.textSecondary }]}>{imageLabel}</Text>
                {controls('next')}
              </View>}
              <FlatList horizontal style={styles.thumbScroll} contentContainerStyle={styles.thumbs} data={available}
                initialNumToRender={4} maxToRenderPerBatch={4} windowSize={3} extraData={selectedIndex}
                keyExtractor={(index) => String(index)} showsHorizontalScrollIndicator={false} accessibilityLabel="Product image thumbnails"
                renderItem={({ item: index, index: number }) => (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Select product image ${number + 1}`}
                    accessibilityState={{ selected: selectedIndex === index }} onPress={() => go(number)}
                    style={[styles.thumb, styles.photo, { borderColor: selectedIndex === index ? colors.brand : colors.border }]}>
                    <CachedPhoto key={urls[index]} uri={native && urls[index].includes('/media/product/') ? `${urls[index]}?size=tile` : urls[index]}
                      priority="low" onError={() => undefined} />
                  </Pressable>
                )}
              />
            </>
          ) : null}
        </>
      ) : (
        <View style={[styles.stage, styles.unavailable, { borderColor: colors.border, backgroundColor: colors.surfaceMuted }]}>
          <UiIcon name="image-outline" size={30} color={colors.textSoft} />
          <Text style={[styles.label, { color: colors.textSecondary }]}>Product photos unavailable</Text>
        </View>
      )}
      {Platform.OS === 'android' ? viewer && <Portal hostName="android-browse-sheets">
        <Reanimated.View entering={reduceMotion ? undefined : FadeIn.duration(180)}
          style={[styles.androidViewer, { backgroundColor: colors.background }]}>{viewerContent}</Reanimated.View>
      </Portal> : <Modal visible={viewer} animationType={reduceMotion ? 'none' : 'fade'} presentationStyle="fullScreen"
        onRequestClose={close} onShow={() => focus(closeButton.current)}>
        <GestureHandlerRootView style={styles.viewerRoot}>{viewerContent}</GestureHandlerRootView>
      </Modal>}
    </View>
  );
}

function PhotoZoom({ source, size, zoomRequest, onZoomChange, onPage, label, onError }: {
  source: string; size: number; zoomRequest?: { scale: number }; onZoomChange: (zoomed: boolean) => void;
  onPage?: (direction: number) => void; label: string; onError: () => void;
}) {
  const { reduceMotion } = useDesign();
  const scale = useSharedValue(1);
  const startingScale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startingX = useSharedValue(0);
  const startingY = useSharedValue(0);
  useEffect(() => {
    const next = zoomRequest?.scale ?? 1;
    scale.value = reduceMotion ? next : withSpring(next, photoSpring);
    x.value = 0;
    y.value = 0;
  }, [reduceMotion, scale, x, y, zoomRequest]);
  const pinch = Gesture.Pinch().onStart(() => { startingScale.value = scale.value; })
    .onUpdate((event) => { scale.value = Math.max(1, Math.min(3, startingScale.value * event.scale)); })
    .onEnd(() => {
      const range = size * (scale.value - 1) / 2;
      x.value = withSpring(Math.max(-range, Math.min(range, x.value)), photoSpring);
      y.value = withSpring(Math.max(-range, Math.min(range, y.value)), photoSpring);
      runOnJS(onZoomChange)(scale.value > 1.015);
    });
  const pan = Gesture.Pan().maxPointers(1).onStart(() => { startingX.value = x.value; startingY.value = y.value; })
    .onUpdate(({ translationX, translationY }) => {
      const range = size * (scale.value - 1) / 2;
      x.value = Math.max(-range, Math.min(range, startingX.value + translationX));
      y.value = Math.max(-range, Math.min(range, startingY.value + translationY));
    }).onEnd(({ translationX, translationY, velocityX }) => {
      if (onPage && scale.value <= 1.015 && Math.abs(translationX) > Math.abs(translationY) * 1.5
        && (Math.abs(translationX) > 44 || Math.abs(velocityX) > 640)) {
        runOnJS(onPage)(translationX > 0 ? -1 : 1);
      }
    });
  const position = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  return <GestureDetector gesture={Gesture.Simultaneous(pinch, pan)}>
    <View collapsable={false} style={[styles.zoomBox, styles.photo, { width: size, height: size }]}>
      <Reanimated.View style={[styles.image, position]}>
        <Image source={source} style={styles.image} contentFit="contain" cachePolicy="memory-disk" accessibilityLabel={label} onError={onError} />
      </Reanimated.View>
    </View>
  </GestureDetector>;
}

const styles = StyleSheet.create({
  transitionPlaceholder: { opacity: 0 },
  root: { width: '100%', height: '100%', overflow: 'hidden', borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', gap: 6 },
  compact: { width: 72, height: 72, minHeight: 72, minWidth: 72, flexShrink: 0, borderRadius: radius.md },
  retailPhoto: { borderRadius: 0, padding: 11 },
  retailCompact: { borderRadius: 12, padding: 5 },
  paperTint: { backgroundColor: 'rgba(77,58,38,0.065)' },
  paperTintDark: { backgroundColor: 'rgba(41,29,22,0.14)' },
  photo: { backgroundColor: '#FFFFFF' }, image: { width: '100%', height: '100%' },
  label: { fontSize: 12, lineHeight: 17, textAlign: 'center' },
  gallery: { width: '100%', gap: 8 },
  stage: { aspectRatio: 1.35, width: '100%', borderRadius: radius.md, overflow: 'hidden', touchAction: 'pan-y' },
  nativeStage: { aspectRatio: 1.2, borderRadius: 22 },
  stagePressable: { width: '100%', height: '100%', padding: native ? 17 : 10 },
  unavailable: { alignItems: 'center', justifyContent: 'center', gap: 8 },
  expand: { position: 'absolute', bottom: 11, right: 11, width: 44, height: 44, borderRadius: radius.round, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  indicator: { position: 'absolute', bottom: 17, left: 16, borderRadius: radius.round, paddingHorizontal: 10, paddingVertical: 4 },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 8 },
  galleryButton: { width: 44, height: 44, borderWidth: 1, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
  thumbScroll: { flexGrow: 0, maxHeight: 61 },
  thumbs: { gap: 6, paddingTop: 2, paddingBottom: 4, paddingHorizontal: 8 },
  thumb: { width: 53, height: 53, borderRadius: radius.md, borderWidth: 2, padding: 2 },
  androidViewer: { ...StyleSheet.absoluteFillObject, zIndex: 3000, elevation: 3000 },
  viewerRoot: { flex: 1 }, viewer: { flex: 1, gap: 9, paddingHorizontal: 15 },
  viewerHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  viewerTitle: { fontSize: 20, fontWeight: '700' },
  viewerBody: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  zoomBox: { borderRadius: radius.md, overflow: 'hidden' },
  zoomButton: { minHeight: 44, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 10, gap: 3, flexDirection: 'row', alignItems: 'center' },
});
