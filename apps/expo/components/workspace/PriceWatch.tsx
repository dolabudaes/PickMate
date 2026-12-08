import { Icon as UiIcon } from '../design/Icon';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { agentMoney, type AgentTask } from '../../lib/agentWorkspace';
import { watchConditionReached, watchProductTitle, withinWatchTarget } from '../../lib/myTasksOverview';
import { watchProductSeries, type PriceSeries } from '../../lib/observedTrend';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { acknowledgeAction, MotionPressable, motion } from '../design/Motion';
import { ProductVisual } from '../ProductVisual';
import { PriceChart } from './PriceChart';
import { taskDisplayName, TaskThumbnail } from './Workspace';

export function PriceWatch({ task, series, reachedProductIds }: {
  task: AgentTask; series: PriceSeries[]; reachedProductIds: readonly string[];
}) {
  const { colors, reduceMotion } = useDesign();
  const { getProduct } = usePickMate();
  const [selected, setSelected] = useState<string>();
  const group = (task.product_ids?.length ?? 0) > 1;
  const available = watchProductSeries(series);
  const listing = group ? available.find((item) => item.productId === selected) ?? available.find((item) =>
    item.points.at(-1)?.amount === task.current_price_minor) ?? available[0] : undefined;
  const productId = listing?.productId ?? task.product_id ?? task.product_ids?.[0];
  const product = productId ? getProduct(productId) : null;
  const title = product && (!group || listing) ? watchProductTitle(product) : taskDisplayName(task);
  const currentListing = series.find((item) => item.points.at(-1)?.amount === task.current_price_minor);
  const visibleSeries = listing ? [listing] : currentListing ? [currentListing, ...series.filter((item) => item !== currentListing)] : series;
  const points = (listing ?? currentListing)?.points ?? [];
  const first = points[0]?.amount;
  const last = points.at(-1)?.amount;
  const amount = group && listing ? last : task.current_price_minor;
  const previousAmount = useRef(amount);
  const priceShift = useSharedValue(0);
  useEffect(() => {
    if (!reduceMotion && previousAmount.current != null && amount != null && previousAmount.current !== amount) {
      priceShift.value = 4;
      priceShift.value = withTiming(0, { duration: motion.component });
    } else {
      priceShift.value = 0;
    }
    previousAmount.current = amount;
  }, [amount, priceShift, reduceMotion]);
  const priceMotion = useAnimatedStyle(() => ({ transform: [{ translateY: priceShift.value }] }));
  const change = points.length > 1 && first != null && last != null && last === amount ? last - first : undefined;
  const percentage = change != null && first != null && first > 0 ? Math.abs(change) / first * 100 : null;
  const low = points.length ? points.reduce((lowest, point) => Math.min(lowest, point.amount), points[0].amount)
    : group ? null : task.lowest_price_minor;
  const target = task.target_price_minor;
  const groupMatch = group && task.threshold_percent != null && productId != null && reachedProductIds.includes(productId)
    && amount != null && withinWatchTarget(task, amount);
  const reached = task.status === 'active' && (group && task.threshold_percent != null ? groupMatch : watchConditionReached(task, amount));
  const difference = amount != null && target != null ? amount - target : null;
  const completed = task.status === 'completed';
  const paused = task.status === 'paused';
  const needsAttention = task.status === 'blocked' || task.status === 'failed';
  const status = completed ? 'Completed' : paused ? 'Paused' : needsAttention ? 'Needs attention' : reached ? 'Target reached' : amount == null ? 'Waiting for a price' : 'Watching';
  const statusColor = reached || completed ? colors.success : needsAttention ? colors.warning : colors.textSecondary;
  return <View style={styles.body}>
    <View style={[styles.hero, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <View style={[styles.photo, { backgroundColor: colors.surfaceMuted }]}
        accessibilityElementsHidden importantForAccessibility='no-hide-descendants'>
        {product ? <ProductVisual product={product} size={58} /> : <TaskThumbnail task={{ ...task, product_id: productId }} size={58} />}
      </View>
      <View style={styles.heroCopy}>
        <Text accessibilityRole='header' accessibilityLabel={group && !listing ? title : product?.name || title} numberOfLines={2}
          style={[styles.title, { color: colors.textStrong }]}>{title}</Text>
        <View style={styles.statusLine}>
          <UiIcon name={reached ? 'checkmark-circle' : paused ? 'pause-circle-outline' : 'ellipse'} size={reached || paused ? 14 : 7} color={statusColor} />
          <Text style={[styles.status, { color: statusColor }]}>{status}</Text>
        </View>
      </View>
    </View>
    <View style={styles.current}>
      <Text style={[styles.label, { color: colors.textSecondary }]}>{needsAttention && amount != null ? 'Last price' : group && !listing ? 'Lowest current price' : 'Current price'}</Text>
      <Animated.View style={priceMotion}>
        <Text style={[styles.price, { color: colors.textStrong }]} maxFontSizeMultiplier={1.4} numberOfLines={1}>
          {agentMoney(amount, task.currency)}
        </Text>
      </Animated.View>
      {change != null && <View style={styles.changeLine}>
        <View style={[styles.change, { backgroundColor: change < 0 ? colors.successSoft : colors.surfaceMuted }]}>
          <UiIcon name={change < 0 ? 'arrow-down' : change > 0 ? 'arrow-up' : 'remove'} size={14} color={change < 0 ? colors.success : colors.textSecondary} />
          <Text accessibilityLabel={change === 0 ? 'Unchanged' : `${change < 0 ? 'Down' : 'Up'} ${agentMoney(Math.abs(change), task.currency)}${percentage == null ? '' : `, ${percentage.toFixed(1)} percent`}`}
            style={[styles.changeText, { color: change < 0 ? colors.success : colors.textSecondary }]}>
            {change === 0 ? 'Unchanged' : `${agentMoney(Math.abs(change), task.currency)}${percentage == null ? '' : ` (${percentage.toFixed(1)}%)`}`}
          </Text>
        </View>
        <Text style={[styles.label, { color: colors.textSecondary }]}>Since first recorded price</Text>
      </View>}
    </View>
    {difference != null && <Text style={[styles.gapLabel, { color: reached ? colors.success : colors.textSecondary }]}>
      {difference === 0 ? 'At target price' : `${agentMoney(Math.abs(difference), task.currency)} ${difference < 0 ? 'below target' : 'above target'}`}
    </Text>}
    {group && available.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false}
      accessibilityLabel='Watched products' style={styles.listingRail} contentContainerStyle={styles.listings}>
      {available.map((item) => <MotionPressable key={item.productId} accessibilityRole='button' accessibilityLabel={item.label}
        accessibilityState={{ selected: item === listing }} onPress={() => { if (listing !== item) acknowledgeAction(); setSelected(item.productId); }}
        style={[styles.listing, { backgroundColor: listing === item ? colors.brandSoft : colors.surfaceMuted }]}>
        <Text numberOfLines={1} style={[styles.listingName, { color: listing === item ? colors.brandInk : colors.textSecondary }]}>
          {item.shortLabel ?? item.label}
        </Text>
      </MotionPressable>)}
    </ScrollView>}
    <View style={styles.history}>
      <View style={styles.historyHeading}>
        <Text accessibilityRole='header' style={[styles.section, { color: colors.textStrong }]}>Price history</Text>
        {task.quote_mode === 'simulated' && <Text style={[styles.source, { color: colors.textSecondary }]}>Simulated market</Text>}
      </View>
      <PriceChart series={visibleSeries} currency={task.currency} target={target} feature simulated={task.quote_mode === 'simulated'} />
      {(low != null || target != null) && <View style={[styles.stats, { borderColor: colors.chartGrid }]}>
        {low != null && <View style={styles.stat}><Text style={[styles.label, { color: colors.textSecondary }]}>Observed low</Text>
          <Text style={[styles.statValue, { color: colors.textStrong }]}>{agentMoney(low, task.currency)}</Text></View>}
        {target != null && <View style={styles.stat}><Text style={[styles.label, { color: colors.textSecondary }]}>Target</Text>
          <Text style={[styles.statValue, { color: colors.textStrong }]}>{agentMoney(target, task.currency)}</Text></View>}
      </View>}
    </View>
  </View>;
}

export function WatchFooter({ saving, onChange }: {
  saving: boolean; onChange: () => void;
}) {
  const { colors } = useDesign();
  return <View style={[styles.footer, { backgroundColor: colors.surface, borderColor: colors.chartGrid }]}>
    <MotionPressable accessibilityRole='button' accessibilityLabel='Edit target' disabled={saving}
      style={[styles.footerButton, { backgroundColor: colors.brand }]} onPress={onChange}>
      <UiIcon name='flag-outline' size={17} color={colors.brandContrast} />
      <Text style={[styles.footerLabel, { color: colors.brandContrast }]}>Edit target</Text>
    </MotionPressable>
  </View>;
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 8, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  photo: { width: 60, height: 60, borderRadius: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  heroCopy: { flex: 1, minWidth: 0, gap: 7 },
  title: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.55 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  status: { fontSize: 13, fontWeight: '700' },
  current: { minWidth: 0, gap: 3 },
  label: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  price: { fontVariant: ['tabular-nums'], fontSize: 50, fontWeight: '800', letterSpacing: -2.3 },
  changeLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  change: { flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 8, paddingVertical: 4, paddingHorizontal: 7 },
  changeText: { fontVariant: ['tabular-nums'], fontSize: 13, fontWeight: '700' },
  gapLabel: { marginTop: -6, fontSize: 13, lineHeight: 19, fontWeight: '600' },
  listingRail: { flexGrow: 0, flexShrink: 0 },
  listings: { alignItems: 'center', gap: 6 },
  listing: { paddingHorizontal: 11, minHeight: 44, maxWidth: 138, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  listingName: { fontSize: 13, fontWeight: '700' },
  history: { gap: 9, paddingTop: 4 },
  historyHeading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 7 },
  section: { fontSize: 20, fontWeight: '800', letterSpacing: -0.45 },
  source: { fontSize: 12, fontWeight: '600' },
  stats: { flexDirection: 'row', flexWrap: 'wrap', borderTopWidth: StyleSheet.hairlineWidth, gap: 16, paddingTop: 12, paddingBottom: 4 },
  stat: { flex: 1, minWidth: 83, gap: 3 },
  statValue: { fontSize: 17, fontWeight: '800', letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
  footer: { flexDirection: 'row', gap: 10, paddingHorizontal: 18, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  footerButton: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderRadius: 12, gap: 7 },
  footerLabel: { fontSize: 15, fontWeight: '700' },
});
