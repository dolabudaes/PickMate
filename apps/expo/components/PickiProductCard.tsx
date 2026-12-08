import { Icon as UiIcon, type IconName } from './design/Icon';
import { useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { displayPrice, displaySpec, displayTitle, formatPrice } from '../lib/format';
import type { PickiProductRef } from '../lib/shoppingTurn';
import { useDesign, radius } from '../theme';
import type { Product } from '../types';
import { MotionPressable, useMotionLayout } from './design/Motion';
import { ProductVisual } from './ProductVisual';

type Icon = IconName;
type ProductAction = { label: string; icon: Icon; onPress: () => void; selected?: boolean };

export function PickiProductCard({
  product,
  reference,
  reason,
  onOpen,
  actions = [],
}: {
  product?: Product;
  reference?: PickiProductRef;
  reason?: string;
  onOpen?: () => void;
  actions?: ProductAction[];
}) {
  const { colors } = useDesign();
  const animate = useMotionLayout();
  const [more, setMore] = useState(false);
  const title = product ? displayTitle(product) : reference?.title || 'Product';
  const price = reference?.price != null
    ? formatPrice({ currency: product?.currency || 'USD', currentPrice: reference.price })
    : product ? displayPrice(product) : 'Price unavailable';
  const detail = reference?.specLine || (product ? displaySpec(product) : '');
  const cart = actions.find((item) => item.icon === 'bag-handle-outline');
  const favorite = actions.find((item) => item.icon === 'bookmark' || item.icon === 'bookmark-outline');
  const extra = actions.filter((item) => item !== cart && item !== favorite);
  const summary = (
    <>
      <View style={[styles.thumbnail, { backgroundColor: colors.surfaceMuted }]}>
        {product ? <ProductVisual product={product} size={84} /> : <UiIcon name="image-outline" size={20} color={colors.textSoft} />}
      </View>
      <View style={styles.copy}>
        {reference?.badge ? <Text style={[styles.tag, { color: colors.brandInk }]}>{reference.badge}</Text> : null}
        <Text numberOfLines={2} style={[styles.title, { color: colors.textStrong }]}>{title}</Text>
        <Text style={[styles.price, { color: colors.textStrong }]}>{price}</Text>
        {detail ? <Text numberOfLines={1} style={[styles.detail, { color: colors.textSecondary }]}>{detail}</Text> : null}
      </View>
      {onOpen ? <UiIcon name="chevron-forward" size={16} color={colors.textSoft} /> : null}
    </>
  );
  return (
    <View style={[styles.result, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
      {onOpen ? (
        <MotionPressable accessibilityRole="link" accessibilityLabel={`View ${title}`} onPress={onOpen} style={styles.summary}>
          {summary}
        </MotionPressable>
      ) : <View style={styles.summary}>{summary}</View>}
      {reason ? <Text numberOfLines={3} style={[styles.reason, { color: colors.textSecondary }]}>{reason}</Text> : null}
      {!!actions.length && <View style={[styles.actions, { borderColor: colors.border }]}>
        {cart && <MotionPressable accessibilityRole="button" onPress={cart.onPress}
          style={[styles.primaryAction, { backgroundColor: colors.brandSoft }]}>
          <UiIcon name={cart.icon} size={16} color={colors.brandInk} />
          <Text style={[styles.actionLabel, { color: colors.brandInk }]}>{cart.label}</Text>
        </MotionPressable>}
        <View style={styles.utilities}>
          {favorite && <MotionPressable accessibilityRole="button" accessibilityLabel={`${favorite.label} ${title}`}
            accessibilityState={{ selected: favorite.selected }} onPress={favorite.onPress} style={styles.utility}>
            <UiIcon name={favorite.icon} size={20} color={favorite.selected ? colors.brandInk : colors.textPrimary} />
          </MotionPressable>}
          {!!extra.length && <MotionPressable accessibilityRole="button" accessibilityLabel={`More actions for ${title}`}
            accessibilityState={{ expanded: more }} onPress={() => { animate(); setMore((value) => !value); }} style={styles.utility}>
            <UiIcon name={more ? 'close' : 'ellipsis-horizontal'} size={20} color={colors.textPrimary} />
          </MotionPressable>}
        </View>
      </View>}
      {more && !!extra.length && <View style={[styles.more, { borderColor: colors.border }]}>
          {extra.map((action) => (
            <MotionPressable
              key={action.icon}
              onPress={action.onPress}
              accessibilityRole="button"
              accessibilityState={action.selected == null ? undefined : { selected: action.selected }}
              style={[styles.action, action.selected && { backgroundColor: colors.brandSoft }]}
            >
              <UiIcon name={action.icon} size={15} color={action.selected ? colors.brandInk : colors.textSecondary} />
              <Text style={[styles.actionLabel, { color: action.selected ? colors.brandInk : colors.textPrimary }]}>{action.label}</Text>
            </MotionPressable>
          ))}
        </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  result: { padding: 10, gap: 7, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.xl },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 85 },
  thumbnail: { width: 86, height: 86, alignItems: 'center', justifyContent: 'center', borderRadius: radius.lg, overflow: 'hidden' },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  tag: { fontSize: 11, lineHeight: 14, fontWeight: '700' },
  title: { fontSize: 15, lineHeight: 20, fontWeight: '700' },
  price: { fontSize: 17, lineHeight: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  detail: { fontSize: 12, lineHeight: 17 },
  reason: { fontSize: 13, lineHeight: 19 },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 3, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 4 },
  primaryAction: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, borderRadius: 10 },
  utilities: { flexDirection: 'row', marginLeft: 'auto', alignItems: 'center' },
  utility: { width: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  more: { flexDirection: 'row', flexWrap: 'wrap', gap: 3, borderTopWidth: StyleSheet.hairlineWidth },
  action: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44, paddingHorizontal: 8, borderRadius: radius.md },
  actionLabel: { fontSize: 12, fontWeight: '600' },
});
