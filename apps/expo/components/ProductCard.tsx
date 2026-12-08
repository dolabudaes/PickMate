import { Icon as UiIcon } from './design/Icon';
import { useRef } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { displayListingTitle, displayPrice, displayTitle } from '../lib/format';
import { radius, useDesign } from '../theme';
import type { Product } from '../types';
import { MotionPressable } from './design/Motion';
import { useProductPhotoTransition } from './design/ProductPhotoTransition';
import { ProductVisual } from './ProductVisual';

const native = Platform.OS !== 'web';

export function ProductCard({
  product, onOpen, onCompare, onAdd, onSave, inCart = false, compared = false, saved = false,
}: {
  product: Product;
  onOpen: () => void;
  onCompare?: () => void;
  onAdd?: () => void;
  onSave?: () => void;
  inCart?: boolean;
  compared?: boolean;
  saved?: boolean;
}) {
  const { colors } = useDesign();
  const visual = useRef<View>(null);
  const { begin } = useProductPhotoTransition();
  const title = native ? displayListingTitle(product) : displayTitle(product);
  const rating = product.sourceFields?.averageRating ?? product.rating;
  const reviewCount = product.sourceFields?.ratingNumber ?? product.reviewCount;
  const price = displayPrice(product);
  const hasPrice = price !== 'Price unavailable';
  const facts = product.sourceFields?.details;
  const feature = native ? undefined : ['Connectivity Technology', 'Connector Type', 'Cable Type', 'Number of Channels']
    .map((name) => facts?.[name]).find((value): value is string => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 46);
  const priceTag = <Text numberOfLines={native ? 1 : undefined} adjustsFontSizeToFit={native} minimumFontScale={0.75}
    style={[styles.price, native && styles.nativePrice, { color: hasPrice ? colors.textStrong : colors.textSecondary },
    !hasPrice && styles.priceUnavailable]}>{price}</Text>;
  const compareButton = onCompare && (
    <MotionPressable accessibilityRole="button" accessibilityLabel={compared ? `Remove ${title} from comparison` : `Compare ${title}`}
      accessibilityState={{ selected: compared }} onPress={onCompare} style={native ? styles.compare : styles.icon}>
      <View style={native && [styles.iconFill, { backgroundColor: compared ? colors.brandSoft : colors.surface, borderColor: colors.border }]}>
        <UiIcon name={compared ? 'git-compare' : 'git-compare-outline'} size={native ? 16 : 17} color={compared ? colors.brandInk : colors.textSecondary} />
      </View>
    </MotionPressable>
  );
  return (
    <View style={[styles.card, !native && { backgroundColor: colors.surfaceRaised, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth }]}>
      <MotionPressable accessibilityRole="link" accessibilityLabel={`View ${title}`} onPress={() => begin(product, visual.current, onOpen)}>
        <View ref={visual} collapsable={false} style={[styles.visual, native && styles.nativeVisual]}>
          <ProductVisual product={product} retail={native} />
        </View>
        <View style={styles.body}>
          <Text style={[styles.title, { color: colors.textStrong }]} numberOfLines={2}>{title}</Text>
          {feature ? <Text numberOfLines={1} style={[styles.feature, { color: colors.textSecondary }]}>{feature}</Text> : null}
          {(!native || rating > 0) && <View style={styles.metadata}>
            {!native && priceTag}
            {rating > 0 ? <View style={styles.rating} accessible accessibilityLabel={`${rating.toFixed(1)} out of 5, ${reviewCount} ratings`}>
              <UiIcon name="star" size={native ? 10 : 11} color={native ? colors.textSecondary : colors.warning} />
              <Text style={[styles.ratingText, { color: colors.textSecondary }]}>{rating.toFixed(1)}{!native && reviewCount ? ` (${new Intl.NumberFormat('en', { notation: 'compact' }).format(reviewCount)})` : ''}</Text>
            </View> : null}
          </View>}
        </View>
      </MotionPressable>
      {onSave ? (
        <MotionPressable accessibilityRole="button" accessibilityLabel={saved ? `Remove ${title} from wishlist` : `Save ${title} to wishlist`}
          accessibilityState={{ selected: saved }} onPress={onSave} hitSlop={5} style={styles.save}>
          <View style={[styles.iconFill, { backgroundColor: saved ? colors.brandSoft : colors.surface, borderColor: colors.border }]}>
            <UiIcon name={saved ? 'heart' : 'heart-outline'} size={18} color={saved ? colors.brandInk : colors.textStrong} />
          </View>
        </MotionPressable>
      ) : null}
      {native && compareButton}
      <View style={styles.controls}>
        {native && priceTag}
        {!native && compareButton}
        {onAdd ? (
          <MotionPressable accessibilityRole="button" accessibilityLabel={inCart ? `View ${title} in cart` : `Add ${title} to cart`}
            accessibilityState={{ selected: inCart }} onPress={onAdd} style={styles.icon}>
            {native ? <View style={[styles.addFill, { backgroundColor: inCart ? colors.brandSoft : colors.surfaceMuted }]}><UiIcon name={inCart ? 'checkmark' : 'add'} size={19} color={inCart ? colors.brandInk : colors.textStrong} /></View>
              : <UiIcon name={inCart ? 'cart' : 'cart-outline'} size={19} color={inCart ? colors.brandInk : colors.textSecondary} />}
          </MotionPressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, borderRadius: 14, justifyContent: 'space-between' },
  visual: { width: '100%', aspectRatio: 1.22, overflow: 'hidden', borderRadius: 14 },
  nativeVisual: { aspectRatio: 1.04, borderRadius: 19 },
  body: { paddingTop: native ? 10 : 8, paddingHorizontal: 2, gap: native ? 3 : 4 },
  title: { fontSize: 14, lineHeight: native ? 19 : 18, fontWeight: '600', letterSpacing: native ? -0.22 : -0.12 },
  price: { flex: 1, fontSize: 16, lineHeight: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  nativePrice: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.7 },
  priceUnavailable: { fontSize: 12, lineHeight: 15, fontWeight: '500' },
  metadata: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8, rowGap: 2 },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  ratingText: { fontSize: 11, lineHeight: 16 },
  feature: { fontSize: 12, lineHeight: 16 },
  save: { position: 'absolute', right: 1, top: 1, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  compare: { position: 'absolute', left: 1, top: 1, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  iconFill: { width: native ? 31 : 32, height: native ? 31 : 32, borderRadius: radius.round, borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center', justifyContent: 'center' },
  addFill: { width: 32, height: 32, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
  controls: { flexDirection: 'row', alignItems: 'center', paddingLeft: 2 },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
