import { Icon as UiIcon, type IconName } from './design/Icon';
import { Portal } from '@gorhom/portal';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

import { amazonCatalogId, ownedProductAmount, ownedProductDate, ownedProductLink, ownedProductMinorAmount, type OwnedProduct, type OwnedProductInput } from '../lib/ownedProducts';
import { displayListingTitle } from '../lib/format';
import type { Product } from '../types';
import { radius, useDesign, type DesignColors } from '../theme';
import { MotionPressable, Reveal } from './design/Motion';
import { useResponsiveLayout } from './responsive';
import { useSafeAreaInsets } from 'react-native-safe-area-context';


export function OwnedButton({ label, onPress, icon, primary, danger, disabled }: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useDesign();
  const styles = useEditorStyles();
  const iconColor = primary ? colors.brandContrast : danger ? colors.danger : colors.textPrimary;
  return (
    <MotionPressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, primary && styles.buttonPrimary, (pressed || disabled) && styles.dim]}>
      {icon ? <UiIcon name={icon} size={17} color={iconColor} /> : null}
      <Text style={[styles.buttonText, { color: iconColor }]}>{label}</Text>
    </MotionPressable>
  );
}

export function OwnedDialog({ children, title, busy, onClose }: {
  children: ReactNode;
  title: string;
  busy?: boolean;
  onClose: () => void;
}) {
  const { colors, reduceMotion } = useDesign();
  const { isMobile } = useResponsiveLayout();
  const insets = useSafeAreaInsets();
  const styles = useEditorStyles();
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));
  useEffect(() => {
    if (Platform.OS !== 'android' || !focused) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) onClose();
      return true;
    });
    return () => back.remove();
  }, [busy, focused, onClose]);
  const content = (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.overlay, isMobile && styles.overlayMobile, Platform.OS === 'android' && StyleSheet.absoluteFill, { paddingTop: insets.top + 8 }]}>
        <Reveal style={[styles.dialog, isMobile && styles.dialogMobile]}>
          <View accessibilityViewIsModal style={styles.dialogContent}>
            <View style={styles.dialogHeader}>
              <Text accessibilityRole="header" style={styles.dialogTitle}>{title}</Text>
              <MotionPressable accessibilityRole="button" accessibilityLabel="Close dialog" disabled={busy} onPress={onClose} style={styles.close}>
                <UiIcon name="close-outline" size={24} color={colors.textPrimary} />
              </MotionPressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.dialogBody, { paddingBottom: 20 + insets.bottom }]}>
              {children}
            </ScrollView>
          </View>
        </Reveal>
      </KeyboardAvoidingView>
  );
  if (Platform.OS === 'android') return focused ? <Portal hostName='android-browse-sheets'>{content}</Portal> : null;
  return (
    <Modal visible transparent animationType={reduceMotion ? 'none' : 'fade'} onRequestClose={() => { if (!busy) onClose(); }}>
      {content}
    </Modal>
  );
}

export function OwnedField({ label, multiline, column, ...props }: TextInputProps & { label: string; column?: boolean }) {
  const { colors } = useDesign();
  const styles = useEditorStyles();
  return (
    <View style={[styles.field, column && styles.fieldColumn]}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.textSoft} multiline={multiline}
        style={[styles.input, multiline && styles.multiline]} {...props} />
    </View>
  );
}

function editorValues(asset?: OwnedProduct, catalog?: Product) {
  return {
    name: asset?.name ?? (catalog ? displayListingTitle(catalog).slice(0, 160) : ''),
    model: asset?.model ?? '',
    imageUrl: asset?.image_url && !asset.image_url.startsWith('/') ? asset.image_url : '',
    price: asset?.amount_minor != null && asset.currency ? ownedProductAmount(asset.amount_minor, asset.currency) : '',
    currency: asset?.currency ?? 'USD',
    purchased: asset?.purchased_on ?? '',
    merchant: asset?.merchant ?? '',
    orderUrl: asset?.order_url ?? '',
    productUrl: asset?.product_url ?? '',
    returnBy: asset?.return_by ?? '',
    warrantyUntil: asset?.warranty_until ?? '',
    catalogId: asset?.catalog_product_id ?? catalog?.id ?? '',
    relatedGear: asset?.related_gear.join('\n') ?? '',
    notes: asset?.notes ?? '',
  };
}

const dateFields = [
  { key: 'purchased', label: 'Purchase date' },
  { key: 'returnBy', label: 'Return deadline' },
  { key: 'warrantyUntil', label: 'Warranty expiration' },
] as const;

export function OwnedProductEditor({ asset, catalog, onLookup, onSave, onClose }: {
  asset?: OwnedProduct;
  catalog?: Product;
  onLookup: (id: string) => Promise<Product>;
  onSave: (payload: OwnedProductInput) => Promise<void>;
  onClose: () => void;
}) {
  const { colors } = useDesign();
  const styles = useEditorStyles();
  const [values, setValues] = useState(() => editorValues(asset, catalog));
  const [saving, setSaving] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [error, setError] = useState('');
  const amazonId = amazonCatalogId(values.productUrl);
  const busy = lookingUp || saving;

  function field(key: keyof typeof values, label: string, props: TextInputProps & { column?: boolean } = {}) {
    return <OwnedField key={key} label={label} value={values[key]} editable={!busy}
      onChangeText={(text) => setValues((current) => ({ ...current, [key]: text }))} {...props} />;
  }

  async function lookupProduct(id: string) {
    setLookingUp(true);
    setError('');
    try {
      const product = await onLookup(id);
      setValues((current) => ({
        ...current, catalogId: product.id, name: current.name.trim() ? current.name : displayListingTitle(product).slice(0, 160),
      }));
    } catch {
      setError('This product is outside the PickMate catalog. You can enter its details manually.');
    } finally {
      setLookingUp(false);
    }
  }

  async function save() {
    setError('');
    const name = values.name.trim();
    if (!name) return setError('Enter a product name.');
    for (const { key, label } of dateFields) {
      if (values[key].trim() && !ownedProductDate(values[key])) return setError(`Enter a valid ${label.toLowerCase()} in YYYY-MM-DD format.`);
    }
    const links = [values.orderUrl, values.productUrl, values.imageUrl].map((value) => value.trim());
    if (links.some((url) => url && !ownedProductLink(url))) return setError('Enter valid HTTPS links.');
    const [orderUrl, productUrl, imageUrl] = links;
    if (imageUrl && !isApprovedImage(imageUrl)) return setError('Use a supported product image link or choose a product from the catalog.');
    const currency = values.currency.trim().toUpperCase();
    const enteredPrice = Boolean(values.price.trim());
    const amount = enteredPrice ? ownedProductMinorAmount(values.price, currency) : null;
    if (enteredPrice && amount === null) return setError('Enter a valid purchase price and a three-letter currency code.');
    const relatedGear = values.relatedGear.split('\n').map((item) => item.trim()).filter(Boolean);
    if (relatedGear.length > 12 || relatedGear.some((item) => item.length > 160)) return setError('Enter up to 12 related items, with up to 160 characters per line.');
    setSaving(true);
    try {
      await onSave({
        name,
        model: values.model.trim() || null,
        image_url: imageUrl || null,
        purchased_on: values.purchased.trim() || null,
        merchant: values.merchant.trim() || null,
        amount_minor: amount,
        currency: enteredPrice ? currency : null,
        order_url: orderUrl || null,
        product_url: productUrl || null,
        return_by: values.returnBy.trim() || null,
        warranty_until: values.warrantyUntil.trim() || null,
        catalog_product_id: values.catalogId || null,
        related_gear: relatedGear,
        notes: values.notes.trim() || null,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this product.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <OwnedDialog title={asset ? 'Edit purchase' : 'Add a purchase'} busy={busy} onClose={onClose}>
      {field('name', 'Product name', { maxLength: 160 })}
      <View style={styles.fieldGrid}>
        {field('price', 'Purchase price', { column: true, placeholder: '0.00', keyboardType: 'decimal-pad', maxLength: 18 })}
        {field('purchased', 'Purchase date', { column: true, placeholder: 'YYYY-MM-DD', maxLength: 10 })}
      </View>
      <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: showDetails }}
        onPress={() => setShowDetails((value) => !value)} style={styles.details}>
        <Text style={styles.label}>More details</Text>
        <UiIcon name={showDetails ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSecondary} />
      </MotionPressable>
      {showDetails && <>
      <View style={styles.fieldGrid}>
        {field('model', 'Model', { column: true, maxLength: 160 })}
        {field('currency', 'Currency', { column: true, placeholder: 'USD', autoCapitalize: 'characters', autoCorrect: false, maxLength: 3 })}
        {dateFields.slice(1).map(({ key, label }) => field(key, label, { column: true, placeholder: 'YYYY-MM-DD', maxLength: 10 }))}
        {field('merchant', 'Store', { column: true, maxLength: 160 })}
      </View>
      {field('productUrl', 'Product link', { placeholder: 'https://', keyboardType: 'url', autoCapitalize: 'none', maxLength: 2000 })}
      {amazonId && amazonId !== values.catalogId ? (
        <OwnedButton label={lookingUp ? 'Looking up product…' : 'Match to catalog'} disabled={busy}
          icon="search-outline" onPress={() => { void lookupProduct(amazonId); }} />
      ) : null}
      {values.catalogId ? (
        <View style={styles.catalog}>
          <Text style={styles.help}>Linked to catalog</Text>
          <OwnedButton label="Unlink" disabled={busy} onPress={() => setValues((current) => ({ ...current, catalogId: '' }))} />
        </View>
      ) : null}
      {field('orderUrl', 'Order link', { placeholder: 'https://', keyboardType: 'url', autoCapitalize: 'none', maxLength: 2000 })}
      {field('imageUrl', 'Product image link', { placeholder: 'https://', keyboardType: 'url', autoCapitalize: 'none', maxLength: 2000 })}
      {field('relatedGear', 'Accessories and related devices', { placeholder: 'One item per line', multiline: true, maxLength: 1932 })}
      {field('notes', 'Notes and review', { multiline: true, maxLength: 2000 })}
      </>}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        {lookingUp ? <ActivityIndicator color={colors.brand} accessibilityLabel="Looking up catalog product" /> : null}
        <OwnedButton label="Cancel" disabled={busy} onPress={onClose} />
        <OwnedButton label={saving ? 'Saving…' : 'Save purchase'} primary disabled={busy} onPress={() => { void save(); }} />
      </View>
    </OwnedDialog>
  );
}

const imageHosts = new Set(['m.media-amazon.com', 'images-na.ssl-images-amazon.com', 'images-eu.ssl-images-amazon.com', 'images.amazon.com', 'ecx.images-amazon.com']);

export function isApprovedImage(value: string) {
  const url = ownedProductLink(value);
  return url && imageHosts.has(url.hostname) && !url.search && !url.hash && /^\/images\/I\/[A-Za-z0-9_.,+%=-]+\.(?:jpe?g|png|webp|gif|avif)$/i.test(url.pathname);
}

function useEditorStyles() {
  const { colors } = useDesign();
  return useMemo(() => createStyles(colors), [colors]);
}

function createStyles(colors: DesignColors) {
  return StyleSheet.create({
    button: { alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 13, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.surfaceRaised },
    buttonPrimary: { borderColor: colors.brand, backgroundColor: colors.brand },
    buttonText: { fontSize: 13, fontWeight: '700' },
    dim: { opacity: 0.62 },
    overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, backgroundColor: colors.overlay },
    overlayMobile: { paddingHorizontal: 0, justifyContent: 'flex-end' },
    dialog: { width: '100%', maxWidth: 580, maxHeight: '91%', backgroundColor: colors.surfaceRaised, borderRadius: radius.xl, overflow: 'hidden' },
    dialogMobile: { maxWidth: '100%', maxHeight: '95%', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
    dialogContent: { flexShrink: 1, minHeight: 0 },
    dialogHeader: { paddingHorizontal: 20, paddingVertical: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderColor: colors.border },
    close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    dialogTitle: { color: colors.textStrong, fontSize: 22, fontWeight: '800', flexShrink: 1 },
    dialogBody: { padding: 20, gap: 13 },
    fieldGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    field: { gap: 5 },
    fieldColumn: { flexBasis: 136, flexGrow: 1 },
    details: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    label: { color: colors.textStrong, fontWeight: '700', fontSize: 13 },
    input: { color: colors.textStrong, fontSize: 15, flexGrow: 0, minHeight: 44, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: 11, paddingVertical: 8, backgroundColor: colors.surfaceRaised },
    multiline: { minHeight: 74, textAlignVertical: 'top' },
    catalog: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' },
    help: { color: colors.textSecondary, fontSize: 13 },
    error: { color: colors.danger, fontSize: 14 },
    actions: { gap: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap' },
  });
}
