import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Animated, { Easing, interpolate, ReduceMotion, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useDesign } from '../../theme';
import type { Product } from '../../types';
import { ProductVisual } from '../ProductVisual';
import { motion } from './Motion';

export type PhotoFrame = { x: number; y: number; width: number; height: number };
type Photo = { id: number; product: Product; from: PhotoFrame; to?: PhotoFrame };

const emptyTransition = {
  begin: (_product: Product, _source: View | null, open: () => void) => open(),
  settle: (_productId: string, _to: PhotoFrame) => undefined as void,
};
const PhotoTransition = createContext(emptyTransition);
const PhotoTarget = createContext<string | undefined>(undefined);

export function useProductPhotoTransition() {
  return useContext(PhotoTransition);
}

export function useTransitioningProduct() {
  return useContext(PhotoTarget);
}

export function ProductPhotoTransitionProvider({ children }: { children: ReactNode }) {
  const { reduceMotion } = useDesign();
  const [photo, setPhoto] = useState<Photo>();
  const sequence = useRef(0);
  const timeout = useRef<ReturnType<typeof setTimeout>>();
  const host = useRef<View>(null);
  const origin = useRef({ x: 0, y: 0 });
  const progress = useSharedValue(0);

  const clear = useCallback((id: number) => {
    setPhoto((current) => current?.id === id ? undefined : current);
  }, []);

  useEffect(() => () => clearTimeout(timeout.current), []);
  useEffect(() => {
    if (!photo) return;
    if (reduceMotion) { clear(photo.id); return; }
    if (!photo.to) { progress.value = 0; return; }
    clearTimeout(timeout.current);
    const id = photo.id;
    progress.value = withTiming(1, { duration: motion.page, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System },
      (finished) => { if (finished) runOnJS(clear)(id); });
  }, [clear, photo, progress, reduceMotion]);

  const begin = useCallback((product: Product, source: View | null, open: () => void) => {
    if (!source || reduceMotion || Platform.OS === 'web') { open(); return; }
    let opened = false;
    const navigate = () => { if (!opened) { opened = true; open(); } };
    const fallback = setTimeout(navigate, 55);
    source.measureInWindow((x, y, width, height) => {
      clearTimeout(fallback);
      if (opened) return;
      if (width > 0 && height > 0 && Number.isFinite(y)) {
        const id = ++sequence.current;
        clearTimeout(timeout.current);
        progress.value = 0;
        setPhoto({ id, product, from: { x, y, width, height } });
        timeout.current = setTimeout(() => clear(id), 850);
      }
      navigate();
    });
  }, [clear, progress, reduceMotion]);

  const settle = useCallback((productId: string, to: PhotoFrame) => {
    if (to.width <= 0 || to.height <= 0) return;
    setPhoto((current) => current?.product.id === productId && !current.to ? { ...current, to } : current);
  }, []);

  const from = photo?.from;
  const to = photo?.to ?? from;
  const left = origin.current.x;
  const top = origin.current.y;
  const frame = useAnimatedStyle(() => {
    if (!from || !to) return {};
    const p = progress.value;
    return { left: interpolate(p, [0, 1], [from.x, to.x]) - left, top: interpolate(p, [0, 1], [from.y, to.y]) - top,
      width: interpolate(p, [0, 1], [from.width, to.width]), height: interpolate(p, [0, 1], [from.height, to.height]),
      borderRadius: interpolate(p, [0, 1], [19, 21]) };
  });

  return <PhotoTransition.Provider value={{ begin, settle }}><PhotoTarget.Provider value={photo?.product.id}>
    <View ref={host} collapsable={false} style={styles.host} onLayout={() => {
      host.current?.measureInWindow((x, y) => { origin.current = { x, y }; });
    }}>
      {children}
      {photo && <View pointerEvents='none' accessibilityElementsHidden importantForAccessibility='no-hide-descendants' style={styles.overlay}>
        <Animated.View style={[styles.photo, { left: photo.from.x - left, top: photo.from.y - top, width: photo.from.width, height: photo.from.height }, frame]}>
          <ProductVisual product={photo.product} retail />
        </Animated.View>
      </View>}
    </View>
  </PhotoTarget.Provider></PhotoTransition.Provider>;
}

const styles = StyleSheet.create({
  host: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 40 },
  photo: { position: 'absolute', overflow: 'hidden', borderRadius: 19 },
});
