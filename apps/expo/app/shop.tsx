import { Link, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../components/design/Icon';
import { MotionPressable } from '../components/design/Motion';
import { ProductVisual } from '../components/ProductVisual';
import { ResponsiveContainer } from '../components/ResponsiveContainer';
import { EmptyState, LoadState, Skeleton } from '../components/workspace/Workspace';
import { formatCartPrice, productPreviewLine, selectedCartItems, summarizeCart } from '../lib/cart';
import { displayListingTitle } from '../lib/format';
import { usePickMate } from '../store/PickMateStore';
import { useDesign, type DesignColors } from '../theme';

export default function ShopPreviewScreen() {
  const { productId } = useLocalSearchParams<{ productId?: string }>();
  const id = Array.isArray(productId) ? productId[0] : productId;
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const { cart, cartSelected, getProduct, ensureProduct } = usePickMate();
  const product = getProduct(id);
  const fetchProduct = useRef(ensureProduct);
  fetchProduct.current = ensureProduct;
  const [loading, setLoading] = useState(Boolean(id && !product));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!id || product) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setFailed(false);
    void fetchProduct.current(id).then((item) => {
      if (active) setFailed(!item);
    }).catch(() => {
      if (active) setFailed(true);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [id, product?.id, attempt]);

  const lines = id ? (product ? [productPreviewLine(product)] : []) : selectedCartItems(cart, cartSelected);
  const totals = summarizeCart(lines);
  const close = () => router.canGoBack() ? router.back() : router.replace(id ? '/explore' : '/cart');

  return <SafeAreaView style={s.screen}>
    <ResponsiveContainer maxWidth={670} style={s.header}>
      <MotionPressable accessibilityRole='button' accessibilityLabel='Back' onPress={close} style={s.back}>
        <Icon name='chevron-back' size={25} />
      </MotionPressable>
      <Text accessibilityRole='header' style={s.heading}>Shop preview</Text>
    </ResponsiveContainer>
    <ScrollView showsVerticalScrollIndicator={false}>
      <ResponsiveContainer maxWidth={670} style={s.content}>
        {loading ? <Skeleton label='Loading shop preview' /> : failed && !lines.length ? <LoadState error='This product is unavailable.' retry={() => setAttempt((value) => value + 1)} />
          : lines.length ? <>
            <Text style={s.caption}>Review your selection at local catalog prices.</Text>
            <View style={s.items}>
              {lines.map((line) => {
                const title = line.product ? displayListingTitle(line.product) : line.title;
                const price = summarizeCart([line]).totals[0];
                return <View key={line.productId} style={s.item}>
                  {line.product ? <ProductVisual product={line.product} retail compact size={64} />
                    : <View style={s.placeholder}><Icon name='image-outline' size={22} color={colors.textSoft} /></View>}
                  <View style={s.productCopy}>
                    <Text numberOfLines={2} style={s.name}>{title}</Text>
                    <Text style={s.caption}>Qty {line.quantity}</Text>
                  </View>
                  <Text style={s.lineTotal}>{price ? formatCartPrice(price.amount, price.currency, totals.totals.length > 1 ? 'code' : 'narrowSymbol') : 'Price unavailable'}</Text>
                </View>;
              })}
            </View>
            <View style={s.subtotal}>
              <Text style={s.subtotalLabel}>Subtotal</Text>
              <View style={s.totals}>
                {totals.totals.length ? totals.totals.map(({ currency, amount }) =>
                  <Text key={currency} style={s.amount}>{formatCartPrice(amount, currency, totals.totals.length > 1 ? 'code' : 'narrowSymbol')}</Text>)
                  : <Text style={s.caption}>Price unavailable</Text>}
              </View>
            </View>
            {totals.withoutPrice > 0 && totals.totals.length > 0 && <Text style={s.caption}>Items without prices are excluded.</Text>}
          </> : <EmptyState title='No products selected' message='Select the products you want to review in your cart.' />}
      </ResponsiveContainer>
    </ScrollView>
    <ResponsiveContainer maxWidth={670} style={s.footer}>
      {id && product && <Link href={{ pathname: '/my-stuff', params: { productId: id } }} replace asChild>
        <MotionPressable accessibilityRole='link' style={s.record}><Text style={s.recordLabel}>Record a purchase</Text></MotionPressable>
      </Link>}
      <MotionPressable accessibilityRole='button' style={s.done} onPress={close}>
        <Text style={s.doneLabel}>Done</Text>
      </MotionPressable>
    </ResponsiveContainer>
  </SafeAreaView>;
}

const styles = (c: DesignColors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.background },
  header: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 7 },
  back: { marginLeft: -8, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  heading: { color: c.textStrong, fontWeight: '800', fontSize: 27, letterSpacing: -0.75 },
  content: { gap: 16, paddingTop: 14, paddingBottom: 30 },
  caption: { color: c.textSecondary, fontSize: 14, lineHeight: 19 },
  items: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border },
  item: { flexDirection: 'row', minHeight: 83, alignItems: 'center', gap: 10, paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.border },
  placeholder: { width: 64, height: 64, borderRadius: 12, backgroundColor: c.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
  productCopy: { flex: 1, minWidth: 0, gap: 4 },
  name: { color: c.textStrong, fontSize: 15, lineHeight: 19, fontWeight: '700' },
  lineTotal: { color: c.textStrong, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 1, maxWidth: '31%', textAlign: 'right' },
  subtotal: { flexDirection: 'row', alignItems: 'baseline', gap: 8, justifyContent: 'space-between' },
  subtotalLabel: { color: c.textStrong, fontSize: 16, fontWeight: '700' },
  totals: { alignItems: 'flex-end', gap: 3 },
  amount: { color: c.textStrong, fontSize: 25, fontWeight: '800', letterSpacing: -0.55, fontVariant: ['tabular-nums'] },
  footer: { flexDirection: 'row', gap: 8, paddingTop: 8, paddingBottom: 8 },
  done: { flex: 1, minHeight: 48, borderRadius: 14, backgroundColor: c.brand, alignItems: 'center', justifyContent: 'center' },
  doneLabel: { color: c.brandContrast, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  record: { flex: 1, minHeight: 48, borderRadius: 14, backgroundColor: c.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
  recordLabel: { color: c.textStrong, fontSize: 14, fontWeight: '700', textAlign: 'center' },
});
