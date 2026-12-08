import { Link, router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppScreen } from '../../components/AppScreen';
import { BrowseSheet } from '../../components/catalog/Browse';
import { Icon, type IconName } from '../../components/design/Icon';
import { MotionPressable, useMotionLayout } from '../../components/design/Motion';
import { ProductVisual } from '../../components/ProductVisual';
import { ResponsiveContainer } from '../../components/ResponsiveContainer';
import { EmptyState, LoadState, messageFor } from '../../components/workspace/Workspace';
import { MAX_CART_QUANTITY, formatCartPrice, selectedCartItems, summarizeCart } from '../../lib/cart';
import { displayListingTitle } from '../../lib/format';
import { useSendToPicki } from '../../lib/sendToPicki';
import type { CartItem } from '../../lib/shoppingTurn';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign, type DesignColors } from '../../theme';

const itemCount = (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`;

export default function CartScreen() {
  const { cart, cartSelected, refreshCart, setCartSelected, toggleCartSelected, updateCartQuantity, removeFromCart,
    removeSelectedFromCart, moveCartItemToWishlist } = usePickMate();
  const sendToPicki = useSendToPicki();
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const motionLayout = useMotionLayout();
  const changingCart = useRef(false);
  const loadVersion = useRef(0);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [bulkActionsVisible, setBulkActionsVisible] = useState(false);
  const [lineActionsId, setLineActionsId] = useState<string>();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const selection = selectedCartItems(cart, cartSelected);
  const selectedCount = selection.length;
  const allSelected = cart.length > 0 && selectedCount === cart.length;
  const lineActionsItem = cart.find((item) => item.id === lineActionsId);
  const subtotal = summarizeCart(selection);
  const cartUnits = cart.reduce((total, item) => total + item.quantity, 0);

  const reload = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoadError('');
    try {
      await refreshCart();
      if (version === loadVersion.current) setReady(true);
    } catch (error) {
      if (version === loadVersion.current) setLoadError(messageFor(error));
    }
  }, [refreshCart]);

  useFocusEffect(useCallback(() => {
    void reload();
    return () => { loadVersion.current++; };
  }, [reload]));

  async function runAction(action: () => Promise<void>, success?: string) {
    if (changingCart.current) return;
    changingCart.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      motionLayout();
      await action();
      if (success) setFeedback({ text: success });
    } catch (error) {
      setFeedback({ text: messageFor(error), error: true });
      void reload();
    } finally {
      changingCart.current = false;
      setBusy(false);
    }
  }

  function share(items: CartItem[]) {
    sendToPicki(items.map(({ productId }) => productId), items.flatMap(({ product }) => product ? [product] : []));
  }

  return <AppScreen padded={false}>
    <ScrollView showsVerticalScrollIndicator={false}>
      <ResponsiveContainer maxWidth={740} style={s.page}>
        <View style={s.titleRow}>
          <Text accessibilityRole='header' style={s.title}>Cart</Text>
          {cart.length > 0 && <Text style={s.meta}>{itemCount(cartUnits)}</Text>}
        </View>
        {feedback && <Text accessibilityRole={feedback.error ? 'alert' : undefined} accessibilityLiveRegion='polite'
          style={feedback.error ? s.error : s.success}>{feedback.text}</Text>}
        {loadError || (!ready && cart.length === 0)
          ? <LoadState error={loadError} retry={() => void reload()} /> : null}
        {cart.length > 0 ? <>
          <View style={s.selectionRow}>
            <Checkbox label='Select all products' caption={selectedCount ? `${selectedCount} selected` : 'Select all'}
              checked={allSelected} mixed={selectedCount > 0 && !allSelected} disabled={busy}
              onPress={() => setCartSelected(allSelected ? [] : cart.map(({ productId }) => productId))} />
            {selectedCount > 0 && <MotionPressable accessibilityRole='button' accessibilityLabel='More actions for selected products'
              accessibilityState={{ expanded: bulkActionsVisible, disabled: busy }} disabled={busy}
              onPress={() => setBulkActionsVisible(true)} style={s.iconHit}>
              <Icon name='ellipsis-horizontal' size={21} color={colors.textStrong} />
            </MotionPressable>}
          </View>
          {cart.map((item) => <CartLine key={item.id} item={item} selected={cartSelected.includes(item.productId)} disabled={busy}
            onSelect={() => toggleCartSelected(item.productId)}
            onChangeQuantity={(quantity) => void runAction(() => updateCartQuantity(item.productId, quantity))}
            onRemove={() => void runAction(() => removeFromCart(item.productId), 'Product removed')}
            onMore={() => setLineActionsId(item.id)} />)}
        </> : ready && !loadError && <View style={s.empty}>
          <View style={s.emptyIcon}><Icon name='cart' size={26} color={colors.brandInk} /></View>
          <EmptyState title='Your cart is empty'
            action={<CartButton label='Explore products' primary onPress={() => router.push('/explore')} />} />
        </View>}
      </ResponsiveContainer>
    </ScrollView>
    {cart.length > 0 && <View style={s.footer}>
      <ResponsiveContainer maxWidth={740} style={s.footerContent}>
        <View style={s.subtotal}>
          <Text style={s.subtotalLabel}>Subtotal</Text>
          {!selectedCount ? <Text style={s.amount}>$0.00</Text>
            : subtotal.totals.length ? subtotal.totals.map(({ currency, amount }) =>
              <Text key={currency} style={s.amount}>{formatCartPrice(amount, currency, subtotal.totals.length > 1 ? 'code' : 'narrowSymbol')}</Text>)
              : <Text style={s.meta}>Price unavailable</Text>}
          {subtotal.withoutPrice > 0 && subtotal.totals.length > 0 && <Text style={s.meta}>{subtotal.withoutPrice === 1 ? '1 product' : `${subtotal.withoutPrice} products`} without a price</Text>}
        </View>
        <View style={s.footerActions}>
          <CartButton label='Send to Picki' icon='picki' disabled={!selectedCount || busy} onPress={() => share(selection)} />
          <CartButton label='Shop' disabled={!selectedCount || busy} primary onPress={() => router.push('/shop')} />
        </View>
      </ResponsiveContainer>
    </View>}
    <BrowseSheet title='Selected products' contentHeight={133} visible={bulkActionsVisible} onClose={() => setBulkActionsVisible(false)}>
      <CartMenuAction icon='trash-outline' label='Remove selected' destructive onPress={() => {
        setBulkActionsVisible(false);
        void runAction(removeSelectedFromCart, 'Selected products removed');
      }} />
    </BrowseSheet>
    <BrowseSheet title='Product actions' contentHeight={183} visible={Boolean(lineActionsItem)} onClose={() => setLineActionsId(undefined)}>
      {lineActionsItem && <View>
        <CartMenuAction icon='favorite' label='Move to Favorites' onPress={() => {
          setLineActionsId(undefined);
          void runAction(() => moveCartItemToWishlist(lineActionsItem.productId), 'Moved to Favorites');
        }} />
        <CartMenuAction icon='picki' label='Send to Picki' onPress={() => {
          setLineActionsId(undefined);
          share([lineActionsItem]);
        }} />
      </View>}
    </BrowseSheet>
  </AppScreen>;
}

function CartLine({ item, selected, disabled, onSelect, onChangeQuantity, onRemove, onMore }: {
  item: CartItem; selected: boolean; disabled: boolean; onSelect: () => void;
  onChangeQuantity: (quantity: number) => void; onRemove: () => void; onMore: () => void;
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const name = item.product ? displayListingTitle(item.product) : item.title;
  const price = item.price != null && item.currency ? formatCartPrice(item.price, item.currency, item.currency === 'USD' ? 'narrowSymbol' : 'code') : null;
  const details = item.product?.sourceFields?.details;
  const specification = ['Color', 'Connectivity Technology'].map((key) => details?.[key])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0 && value.trim().length < 26)
    .map((value) => value.trim()).join(' · ');

  return <View style={s.line}>
    <Checkbox label={`Select ${name}`} checked={selected} disabled={disabled} onPress={onSelect} />
    {item.product ? <Link href={{ pathname: '/product/[id]', params: { id: item.productId } }} asChild>
      <MotionPressable accessibilityRole='link' accessibilityLabel={`View ${name}`}>
        <ProductVisual product={item.product} compact size={76} retail />
      </MotionPressable>
    </Link> : <View style={s.placeholder}><Icon name='image-outline' size={23} color={colors.textSoft} /></View>}
    <View style={s.lineCopy}>
      <Text style={s.lineTitle} numberOfLines={2}>{name}</Text>
      {specification ? <Text style={s.meta} numberOfLines={1}>{specification}</Text> : null}
      <Text style={price ? s.price : s.meta}>{price ?? 'Price unavailable'}</Text>
      <View style={s.lineControls}>
        <View style={s.stepper}>
          <QuantityButton icon='remove' label={`Decrease quantity for ${name}`} disabled={disabled || item.quantity <= 1}
            onPress={() => onChangeQuantity(item.quantity - 1)} />
          <Text accessibilityLabel={`Quantity ${item.quantity}`} accessibilityLiveRegion='polite' style={s.quantity}>{item.quantity}</Text>
          <QuantityButton icon='add' label={`Increase quantity for ${name}`} disabled={disabled || item.quantity >= MAX_CART_QUANTITY}
            onPress={() => onChangeQuantity(item.quantity + 1)} />
        </View>
        <View style={s.lineActions}>
          <MotionPressable accessibilityRole='button' accessibilityLabel={`Remove ${name}`} disabled={disabled}
            style={s.iconHit} onPress={onRemove}><Icon name='trash-outline' size={18} color={colors.textSecondary} /></MotionPressable>
          <MotionPressable accessibilityRole='button' accessibilityLabel={`More actions for ${name}`} disabled={disabled}
            style={s.iconHit} onPress={onMore}><Icon name='ellipsis-horizontal' size={20} color={colors.textSecondary} /></MotionPressable>
        </View>
      </View>
    </View>
  </View>;
}

function Checkbox({ label, caption, checked, mixed = false, disabled, onPress }: {
  label: string; caption?: string; checked: boolean; mixed?: boolean; disabled: boolean; onPress: () => void;
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const active = checked || mixed;
  return <MotionPressable accessibilityRole='checkbox' accessibilityLabel={label} accessibilityState={{ checked: mixed ? 'mixed' : checked, disabled }}
    disabled={disabled} onPress={onPress} style={caption ? s.checkboxWithCaption : s.iconHit}>
    <View style={[s.checkbox, active && s.checkboxActive]}>
      {active && <Icon name={mixed ? 'remove' : 'checkmark'} size={15} color={colors.brandContrast} />}
    </View>
    {caption && <Text style={s.checkboxCaption}>{caption}</Text>}
  </MotionPressable>;
}

function CartButton({ label, icon, primary = false, disabled = false, onPress }: {
  label: string; icon?: IconName; primary?: boolean; disabled?: boolean; onPress: () => void;
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const color = disabled ? colors.textSoft : primary ? colors.brandContrast : colors.textStrong;
  return <MotionPressable accessibilityRole='button' accessibilityState={{ disabled }} disabled={disabled}
    style={[s.button, primary ? s.buttonPrimary : s.buttonSecondary, disabled && s.buttonDisabled]} onPress={onPress}>
    {icon && <Icon name={icon} size={17} color={color} disabled={disabled} />}
    <Text style={[s.buttonLabel, { color }]}>{label}</Text>
  </MotionPressable>;
}

function CartMenuAction({ icon, label, destructive = false, onPress }: {
  icon: IconName; label: string; destructive?: boolean; onPress: () => void;
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  return <MotionPressable accessibilityRole='button' style={s.menuAction} onPress={onPress}>
    <Icon name={icon} size={20} color={destructive ? colors.danger : colors.textSecondary} />
    <Text style={[s.menuLabel, destructive && s.error]}>{label}</Text>
  </MotionPressable>;
}

function QuantityButton({ label, icon, disabled, onPress }: { label: string; icon: 'add' | 'remove'; disabled: boolean; onPress: () => void }) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  return <MotionPressable accessibilityRole='button' accessibilityLabel={label} accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} style={s.iconHit}>
    <Icon name={icon} size={17} color={disabled ? colors.textSoft : colors.textStrong} />
  </MotionPressable>;
}

const styles = (c: DesignColors) => StyleSheet.create({
  page: { paddingTop: 9, paddingBottom: 22 },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 11 },
  title: { color: c.textStrong, fontSize: 34, fontWeight: '800', letterSpacing: -1.25 },
  meta: { color: c.textSecondary, fontSize: 13, lineHeight: 18 },
  empty: { alignItems: 'center', gap: 14, paddingTop: 60 },
  emptyIcon: { width: 58, height: 58, borderRadius: 20, backgroundColor: c.brandSoft, alignItems: 'center', justifyContent: 'center' },
  selectionRow: { flexDirection: 'row', justifyContent: 'space-between', borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth },
  line: { flexDirection: 'row', gap: 7, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.border },
  placeholder: { width: 76, height: 76, backgroundColor: c.surfaceMuted, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  lineCopy: { flex: 1, minWidth: 0, gap: 3 },
  lineTitle: { color: c.textStrong, fontSize: 15, lineHeight: 20, fontWeight: '700' },
  price: { color: c.textStrong, fontSize: 19, fontWeight: '800', letterSpacing: -0.45, fontVariant: ['tabular-nums'] },
  lineControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', marginTop: 4 },
  lineActions: { flexDirection: 'row', marginLeft: 'auto' },
  stepper: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.surfaceMuted, borderRadius: 13 },
  quantity: { minWidth: 20, textAlign: 'center', fontSize: 15, fontWeight: '600', color: c.textStrong },
  iconHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  checkboxWithCaption: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 11 },
  checkboxCaption: { fontSize: 14, fontWeight: '600', color: c.textStrong },
  checkbox: { width: 20, height: 20, borderWidth: 1, borderRadius: 5, backgroundColor: c.surface, borderColor: c.borderStrong, alignItems: 'center', justifyContent: 'center' },
  checkboxActive: { backgroundColor: c.brand, borderColor: c.brand },
  footer: { paddingVertical: 12, backgroundColor: c.surface, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border },
  footerContent: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 },
  subtotal: { minWidth: 79, flex: 1, gap: 2 },
  subtotalLabel: { fontSize: 13, fontWeight: '600', color: c.textSecondary },
  amount: { color: c.textStrong, fontSize: 22, fontWeight: '800', letterSpacing: -0.55, fontVariant: ['tabular-nums'] },
  footerActions: { flexDirection: 'row', alignItems: 'center', gap: 7, marginLeft: 'auto' },
  button: { minHeight: 48, paddingHorizontal: 12, minWidth: 73, borderRadius: 14, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center' },
  buttonPrimary: { backgroundColor: c.brand },
  buttonSecondary: { backgroundColor: c.surfaceMuted },
  buttonDisabled: { backgroundColor: c.surfaceMuted },
  buttonLabel: { fontWeight: '700', fontSize: 14, textAlign: 'center' },
  menuAction: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 50, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.border },
  menuLabel: { flexShrink: 1, fontSize: 15, fontWeight: '600', color: c.textStrong },
  error: { color: c.danger, fontSize: 14, paddingVertical: 6 },
  success: { color: c.success, fontWeight: '600', fontSize: 14, paddingVertical: 6 },
});
