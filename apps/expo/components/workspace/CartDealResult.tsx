import { Icon as UiIcon } from '../design/Icon';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { agentMoney, type AgentTask } from '../../lib/agentWorkspace';
import { watchProductTitle } from '../../lib/myTasksOverview';
import { useDesign } from '../../theme';
import { MotionPressable, useMotionLayout } from '../design/Motion';
import { ShoppingResultProduct, shoppingProductStyles } from './ShoppingResultProduct';
import { Action, TaskThumbnail } from './Workspace';

type Price = {
  merchant: string;
  price_minor: number;
  shipping_minor: number;
  total_minor: number;
  offer_terms?: string | null;
  discount_minor?: number;
};
type DealLine = {
  product_id: string;
  title: string;
  quantity: number;
  baseline: Price | null;
  best: Price | null;
  conditional: Price | null;
  prices: Price[];
  alternative: { product_id: string; title: string; price: Price; additional_savings_minor: number } | null;
};
type CartPlan = {
  currency: string;
  source: 'simulated_market';
  baseline_total_minor: number | null;
  optimized_total_minor: number | null;
  potential_savings_minor: number | null;
  conditional_total_minor: number | null;
  items: DealLine[];
};

function cartPlan(value: unknown): CartPlan | undefined {
  if (!value || typeof value !== 'object' || !('source' in value) || value.source !== 'simulated_market') return;
  if (!('items' in value) || !Array.isArray(value.items) || !('currency' in value) || typeof value.currency !== 'string') return;
  return value as CartPlan;
}

export function CartDealResult({ task, result }: { task: AgentTask; result: unknown }) {
  const { colors } = useDesign();
  const layout = useMotionLayout();
  const [showCart, setShowCart] = useState(false);
  const [alternativeLimit, setAlternativeLimit] = useState(2);
  const plan = cartPlan(result);
  if (!plan) return null;
  const money = (value: number | null) => agentMoney(value, plan.currency);
  const covered = plan.baseline_total_minor != null && plan.optimized_total_minor != null;
  const savings = covered ? plan.potential_savings_minor ?? 0 : 0;
  const alternatives = plan.items.flatMap(({ alternative, title, product_id }) => alternative ? [{ alternative, title, product_id }] : []);
  return <View style={styles.content}>
    <View style={[styles.summary, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text accessibilityRole='header' style={[styles.section, { color: colors.textStrong }]}>Find Deals</Text>
      {covered ? <>
        {savings > 0 ? <View style={styles.headline}>
          <Text style={[styles.savings, { color: colors.success }]}>{money(savings)}</Text>
          <Text style={[styles.savingsLabel, { color: colors.textStrong }]}>potential savings</Text>
        </View> : <Text style={[styles.savingsLabel, { color: colors.textStrong }]}>No lower total found</Text>}
        <View style={styles.columns}>
          <View style={[styles.cost, { backgroundColor: colors.surfaceMuted }]}>
            <Text style={[styles.caption, { color: colors.textSecondary }]}>Original cart</Text>
            <Text style={[styles.oldPrice, { color: colors.textStrong }]}>{money(plan.baseline_total_minor)}</Text>
          </View>
          <View style={[styles.cost, { backgroundColor: colors.surfaceMuted }]}>
            <Text style={[styles.caption, { color: colors.textSecondary }]}>Optimized cart</Text>
            <Text style={[styles.newPrice, { color: colors.textStrong }]}>{money(plan.optimized_total_minor)}</Text>
          </View>
        </View>
        {plan.conditional_total_minor != null && plan.optimized_total_minor != null && plan.conditional_total_minor < plan.optimized_total_minor && (
          <Text style={[styles.caption, { color: colors.textSecondary }]}>With simulated member pricing · {money(plan.conditional_total_minor)}</Text>
        )}
      </> : <Text style={[styles.caption, { color: colors.textSecondary }]}>Some products are unavailable, so a full cart total could not be calculated.</Text>}
      <Text style={[styles.caption, { color: colors.textSecondary }]}>Simulated prices · Shipping included · Before tax</Text>
    </View>
    {alternatives.length > 0 && <View style={styles.alternatives}>
      <Text accessibilityRole='header' style={[styles.section, { color: colors.textStrong }]}>Lower-priced alternatives</Text>
      <View style={shoppingProductStyles.grid}>
        {alternatives.slice(0, alternativeLimit).map(({ alternative, title, product_id }) => <View key={product_id} style={shoppingProductStyles.column}>
          <ShoppingResultProduct id={alternative.product_id} title={alternative.title}
            price={`${money(alternative.price.total_minor)} each`}
            detail={`For ${watchProductTitle({ name: title, id: product_id, brand: '' })}`}
            note={`${money(alternative.additional_savings_minor)} less if swapped`} />
        </View>)}
      </View>
      <Text style={[styles.caption, { color: colors.textSecondary }]}>Same category. Check compatibility before swapping.</Text>
      {alternatives.length > alternativeLimit && <Action label='More alternatives' icon='chevron-down-outline'
        onPress={() => { layout(); setAlternativeLimit((limit) => limit + 4); }} />}
    </View>}
    {plan.items.length > 0 && <>
      <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: showCart }}
        style={[styles.cartDisclosure, { borderColor: colors.border }]} onPress={() => { layout(); setShowCart((value) => !value); }}>
        <Text style={[styles.itemTitle, { color: colors.textStrong }]}>{showCart ? 'Hide cart prices' : 'Show cart prices'} · {plan.items.length}</Text>
        <UiIcon name={showCart ? 'chevron-up' : 'chevron-down'} color={colors.textSecondary} size={16} />
      </MotionPressable>
      {showCart && <View style={styles.lines}>
        {plan.items.map((item) => <CartDealLine key={item.product_id} item={item} task={task} currency={plan.currency} />)}
      </View>}
    </>}
  </View>;
}

function CartDealLine({ item, task, currency }: { item: DealLine; task: AgentTask; currency: string }) {
  const { colors } = useDesign();
  const layout = useMotionLayout();
  const [expanded, setExpanded] = useState(false);
  const title = watchProductTitle({ name: item.title, id: item.product_id, brand: '' });
  const money = (value: number) => agentMoney(value, currency);
  const choice = item.best;
  return <View style={[styles.line, { borderColor: colors.border }]}>
    <View style={styles.inline}>
      <TaskThumbnail task={{ ...task, product_id: item.product_id }} size={51} />
      <View style={styles.itemCopy}>
        <Text numberOfLines={2} accessibilityLabel={item.title} style={[styles.itemTitle, { color: colors.textStrong }]}>{title}</Text>
        <Text style={[styles.caption, { color: colors.textSecondary }]}>Qty {item.quantity}</Text>
      </View>
      <Text style={[styles.itemPrice, { color: colors.textStrong }]}>{choice ? money(choice.total_minor * item.quantity) : 'Unavailable'}</Text>
    </View>
    {item.prices.length > 0 && <MotionPressable accessibilityRole='button' accessibilityState={{ expanded }}
      style={styles.disclosure} onPress={() => { layout(); setExpanded(!expanded); }}>
      <Text style={[styles.caption, { color: colors.brandInk, fontWeight: '700' }]}>{expanded ? 'Hide prices' : 'View prices'}</Text>
      <UiIcon name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.brandInk} size={14} />
    </MotionPressable>}
    {expanded && item.prices.map((price, index) => <View key={`${price.merchant}:${index}`} style={[styles.priceRow, { backgroundColor: colors.surfaceMuted }]}>
      <View style={styles.itemCopy}>
        <Text style={[styles.itemTitle, { color: colors.textStrong }]}>Price option {index + 1}</Text>
        <Text style={[styles.caption, { color: colors.textSecondary }]}>
          {money(price.price_minor + (price.discount_minor ?? 0))} item
          {price.discount_minor ? ` − ${money(price.discount_minor)} discount` : ''}
          {price.shipping_minor ? ` + ${money(price.shipping_minor)} shipping` : ' · free shipping'}
        </Text>
        {price.offer_terms && <Text style={[styles.caption, { color: colors.warning }]}>{price.offer_terms}</Text>}
      </View>
      <Text style={[styles.itemPrice, { color: colors.textStrong }]}>{money(price.total_minor)} each</Text>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  content: { gap: 17 }, summary: { padding: 14, gap: 10, borderRadius: 17, borderWidth: StyleSheet.hairlineWidth },
  headline: { gap: 1 }, alternatives: { gap: 11 },
  section: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.4 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 9 }, columns: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  cost: { flex: 1, minWidth: 109, gap: 4, borderRadius: 10, padding: 10 }, newPrice: { fontSize: 22, fontWeight: '800', letterSpacing: -0.5, fontVariant: ['tabular-nums'] },
  oldPrice: { fontSize: 22, fontWeight: '700', letterSpacing: -0.5, fontVariant: ['tabular-nums'] },
  savings: { fontSize: 43, lineHeight: 49, letterSpacing: -1.8, fontWeight: '800', fontVariant: ['tabular-nums'] },
  savingsLabel: { fontSize: 16, lineHeight: 22, fontWeight: '700' }, caption: { fontSize: 12, lineHeight: 16 },
  lines: { gap: 12 }, line: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 10, gap: 6 },
  itemCopy: { flex: 1, minWidth: 0, gap: 3 }, itemTitle: { fontSize: 14, lineHeight: 18, fontWeight: '700' },
  itemPrice: { fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'] },
  disclosure: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5 },
  cartDisclosure: { minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  priceRow: { padding: 9, borderRadius: 9, flexDirection: 'row', alignItems: 'center', gap: 6 },
});
