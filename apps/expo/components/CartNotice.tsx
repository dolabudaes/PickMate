import { router, usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { displayListingTitle } from '../lib/format';
import { usePickMate } from '../store/PickMateStore';
import { useDesign } from '../theme';
import { Icon } from './design/Icon';
import { MotionPressable, Reveal } from './design/Motion';

export function CartNotice() {
  const { cartNotice, dismissCartNotice, getProduct, cart } = usePickMate();
  const { colors } = useDesign();
  const pathname = usePathname();
  const { bottom } = useSafeAreaInsets();
  const dismiss = useRef(dismissCartNotice);
  dismiss.current = dismissCartNotice;
  useEffect(() => {
    if (!cartNotice) return;
    const timeout = setTimeout(() => dismiss.current(), 5000);
    return () => clearTimeout(timeout);
  }, [cartNotice]);
  if (!cartNotice || pathname === '/cart') return null;
  const product = getProduct(cartNotice.productId) || cart.find((item) => item.productId === cartNotice.productId)?.product;
  return <View pointerEvents='box-none' style={[styles.position, pathname.startsWith('/product/') && { bottom: 62 + Math.max(bottom, 8) }]}>
    <Reveal playKey={cartNotice.productId} style={[styles.notice, { backgroundColor: colors.surfaceRaised, borderColor: colors.borderStrong }]}>
      <View style={styles.row}>
        <View style={[styles.mark, { backgroundColor: cartNotice.already ? colors.surfaceMuted : colors.successSoft }]}>
          <Icon name={cartNotice.already ? 'cart' : 'checkmark'} size={19} color={cartNotice.already ? colors.textSecondary : colors.success} />
        </View>
        <View accessibilityLiveRegion='polite' style={styles.copy}>
          <Text style={[styles.title, { color: colors.textStrong }]}>{cartNotice.already ? 'Already in your cart' : 'Added to your cart'}</Text>
          {product && <Text numberOfLines={1} style={[styles.name, { color: colors.textSecondary }]}>{displayListingTitle(product)}</Text>}
        </View>
        <MotionPressable accessibilityRole='button' onPress={() => { dismissCartNotice(); router.push('/cart'); }} style={styles.view}>
          <Text style={[styles.link, { color: colors.brandInk }]}>View Cart</Text>
        </MotionPressable>
        <MotionPressable accessibilityRole='button' accessibilityLabel='Dismiss cart confirmation' onPress={dismissCartNotice} style={styles.close}>
          <Icon name='close' size={19} color={colors.textSecondary} />
        </MotionPressable>
      </View>
    </Reveal>
  </View>;
}

const styles = StyleSheet.create({
  position: { position: 'absolute', left: 12, right: 12, bottom: 13, zIndex: 10, alignItems: 'flex-end' },
  notice: { width: '100%', maxWidth: 380, borderRadius: 14, paddingLeft: 10, paddingVertical: 6, borderWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 }, mark: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, minWidth: 0, gap: 1 }, title: { fontSize: 14, fontWeight: '700' }, name: { fontSize: 12, lineHeight: 17 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, view: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 3 },
  link: { fontSize: 13, fontWeight: '700' },
});
