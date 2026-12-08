import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppScreen } from '../../components/AppScreen';
import { ProductCard } from '../../components/ProductCard';
import { ProductGallery } from '../../components/ProductVisual';
import { ProductReviews } from '../../components/ProductReviews';
import { ResponsiveContainer } from '../../components/ResponsiveContainer';
import { BrowseSheet } from '../../components/catalog/Browse';
import { Icon, type IconName } from '../../components/design/Icon';
import { MotionPressable, Reveal, acknowledgeAction } from '../../components/design/Motion';
import { useProductPhotoTransition, useTransitioningProduct } from '../../components/design/ProductPhotoTransition';
import { useResponsiveLayout } from '../../components/responsive';
import { Skeleton } from '../../components/workspace/Workspace';
import { conversationDisplayTitle } from '../../lib/demo';
import { displayListingTitle, displayPrice } from '../../lib/format';
import { useSendToPicki } from '../../lib/sendToPicki';
import type { RelatedChat } from '../../lib/shoppingTurn';
import { usePickMate } from '../../store/PickMateStore';
import { radius, useDesign, type DesignColors } from '../../theme';
import type { Product } from '../../types';

type ProductAction = 'cart' | 'favorite';
const native = Platform.OS !== 'web';
const keySpecs = ['Connectivity Technology', 'Speaker Type', 'Recommended Uses For Product', 'Number of Channels', 'Color', 'Product Dimensions'];

export default function ProductDetailScreen() {
  const { colors, styles } = useProductStyles();
  const { id: param } = useLocalSearchParams<{ id: string }>();
  const id = Array.isArray(param) ? param[0] : param;
  const { getProduct, ensureProduct, loadingProducts } = usePickMate();
  const product = getProduct(id);
  const ensure = useRef(ensureProduct);
  ensure.current = ensureProduct;
  const [fetching, setFetching] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!id) { setFetching(false); return; }
    let active = true;
    setFetching(true);
    void ensure.current(id).catch(() => undefined).finally(() => { if (active) setFetching(false); });
    return () => { active = false; };
  }, [id, attempt]);

  if (product) return <ProductDetail key={product.id} product={product} />;

  const waiting = loadingProducts || fetching;
  return <AppScreen padded={false}>
    <ResponsiveContainer maxWidth={1040}>
      {waiting ? <View style={styles.loading}>
        <View style={[styles.loadingPhoto, { backgroundColor: colors.surfaceMuted }]} />
        <Skeleton label="Loading product details" />
      </View> : <View style={styles.loading}>
        <Text accessibilityRole="header" style={styles.title}>Product details are unavailable</Text>
        <View style={styles.actions}>
          <InlineAction icon="refresh-outline" label="Try again" onPress={() => setAttempt((value) => value + 1)} />
          <InlineAction icon="grid-outline" label="Back to Explore" onPress={() => router.replace('/explore')} />
        </View>
      </View>}
    </ResponsiveContainer>
  </AppScreen>;
}

function ProductDetail({ product }: { product: Product }) {
  const insets = useSafeAreaInsets();
  const { settle } = useProductPhotoTransition();
  const transitioningProductId = useTransitioningProduct();
  const { isDesktop } = useResponsiveLayout();
  const { colors, styles } = useProductStyles();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const {
    track, addToCart, cart, savedPicks, removeSavedPick, saveProductToWishlist,
    openQuickTake,
  } = usePickMate();
  const sendToPicki = useSendToPicki();
  const { reduceMotion } = useDesign();
  const [shareOpen, setShareOpen] = useState(false);
  const [allFeatures, setAllFeatures] = useState(false);
  const [allSpecs, setAllSpecs] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const nativeSharePending = useRef(false);
  const [busy, setBusy] = useState<ProductAction>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const scroll = useRef<ScrollView>(null);
  const sectionsOffset = useRef(0);
  const reviewsOffset = useRef(0);
  const source = product.sourceFields;
  const title = displayListingTitle(product);
  const inCart = cart.some((item) => item.productId === product.id);
  const saved = savedPicks.some((item) => item.productId === product.id);
  const rating = source?.averageRating ?? product.rating;
  const ratingCount = source?.ratingNumber ?? product.reviewCount;
  const brand = (source?.brand || product.brand).trim();
  const modelTitle = brand && title.toLocaleLowerCase().startsWith(`${brand.toLocaleLowerCase()} `)
    ? title.slice(brand.length).trimStart() : title;
  const price = displayPrice(product);
  const tag = source?.categories?.at(-1) || source?.mainCategory || product.category;
  const features = source?.features?.filter(Boolean).map((entry) => native ? readableFeature(entry) : entry) ?? [];
  const descriptions = source?.description?.filter(Boolean) ?? [];
  const detailRows = Object.entries(source?.details ?? {}).flatMap(([key, value]) => {
    const text = specificationText(value);
    return text ? [{ key, value: text }] : [];
  });
  const defaultSpecs = keySpecs.flatMap((name) => detailRows.filter(({ key }) => key === name));
  const displayedSpecs = !native || allSpecs ? detailRows : (defaultSpecs.length ? defaultSpecs : detailRows).slice(0, 4);
  const displayedFeatures = !native || allFeatures ? features : features.slice(0, 2);

  useEffect(() => { track('product_viewed', product.id); }, [product.id]);

  async function run(action: ProductAction, operation: () => Promise<void>, fallback: string, success?: string) {
    if (busy) return;
    setBusy(action);
    setError('');
    setNotice('');
    try {
      await operation();
      if (success) {
        setNotice(success);
        acknowledgeAction();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(undefined);
    }
  }

  function shareExternally() {
    const url = `pickmate:///product/${encodeURIComponent(product.id)}`;
    const content = Platform.OS === 'ios' ? { message: title, url } : { title, message: `${title}\n${url}` };
    void Share.share(content, { dialogTitle: 'Share product' }).catch(() => setError('Could not open sharing.'));
  }

  function openDeviceShare() {
    setShareOpen(false);
    if (Platform.OS === 'ios') {
      nativeSharePending.current = true;
    } else {
      shareExternally();
    }
  }

  const favoriteButton = <MotionPressable accessibilityRole="button" accessibilityLabel={saved ? 'Remove favorite' : 'Add to favorites'}
    accessibilityState={{ selected: saved }} disabled={Boolean(busy)} onPress={() =>
      void run('favorite', () => saved ? removeSavedPick(product.id) : saveProductToWishlist(product.id),
        'Favorites could not be updated.', saved ? 'Removed from favorites' : 'Added to favorites')}
    style={styles.footerIcon}>
    <Icon name='favorite' selected={saved} size={native ? 22 : 20} color={saved ? colors.brandInk : colors.textStrong} />
    {!native && <Text style={[styles.footerIconText, saved && styles.selected]}>{saved ? 'Favorited' : 'Favorite'}</Text>}
  </MotionPressable>;
  const shareButton = <MotionPressable accessibilityRole="button" accessibilityLabel="Share product" accessibilityState={{ expanded: shareOpen }}
    onPress={() => setShareOpen(true)} style={styles.footerIcon}>
    <Icon name={native ? 'share-outline' : 'share-social-outline'} size={native ? 22 : 20} color={colors.textStrong} />
    {!native && <Text style={styles.footerIconText}>Share</Text>}
  </MotionPressable>;
  const back = () => router.canGoBack() ? router.back() : router.replace('/explore');

  return <AppScreen padded={false}>
    <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <ResponsiveContainer maxWidth={1120}>
        <View style={styles.backRow}>
          {native ? <MotionPressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={styles.backIcon}>
            <Icon name="chevron-back" size={25} color={colors.textStrong} />
          </MotionPressable> : <InlineAction icon="chevron-back" label="Back" onPress={back} />}
          {tag ? <Text style={styles.muted} numberOfLines={1}>{tag}</Text> : null}
          {native && <View style={styles.headerActions}>{favoriteButton}{shareButton}</View>}
        </View>

        <Reveal phase="page" style={[styles.hero, isDesktop && styles.heroDesktop]}>
          <View style={[styles.gallery, isDesktop && styles.galleryDesktop]}>
            <ProductGallery product={product} onPhotoLayout={transitioningProductId === product.id ? (frame) => settle(product.id, frame) : undefined} />
          </View>
          <View style={[styles.summary, isDesktop && styles.summaryDesktop]}>
            {brand ? <Text style={styles.brand}>{brand}</Text> : null}
            <Text accessibilityRole="header" numberOfLines={3} style={[styles.title, isDesktop && styles.desktopTitle]}>{modelTitle}</Text>
            <View style={styles.priceRow}>
              <Text style={price === 'Price unavailable' ? styles.muted : styles.price}>{price}</Text>
              <MotionPressable accessibilityRole="button" accessibilityLabel="Ask Picki" onPress={() => openQuickTake(product.id)} style={styles.askPicki}>
                <Icon name="picki" size={21} />
                <Text style={styles.askLabel}>Ask Picki</Text>
              </MotionPressable>
            </View>
            <View style={styles.listingMeta}>
              {rating > 0 && <MotionPressable accessibilityRole="button" accessibilityLabel={`Read customer reviews, ${rating.toFixed(1)} stars`}
                style={styles.rating} onPress={() => scroll.current?.scrollTo({ y: sectionsOffset.current + reviewsOffset.current, animated: !reduceMotion })}>
                <Icon name="star" size={native ? 14 : 16} color={native ? colors.textSecondary : colors.warning} />
                <Text style={styles.ratingText}>{rating.toFixed(1)}</Text>
                <Text style={styles.muted}>{native ? `${ratingCount.toLocaleString('en-US')} ratings` : `(${ratingCount.toLocaleString('en-US')} ratings)`}</Text>
                {native && <Icon name="chevron-forward" size={14} color={colors.textSoft} />}
              </MotionPressable>}
            </View>
          </View>
        </Reveal>

        <View style={styles.sections} onLayout={(event) => { sectionsOffset.current = event.nativeEvent.layout.y; }}>
          {(features.length > 0 || descriptions.length > 0 || !native) && <Section title="Highlights">
            {displayedFeatures.length ? displayedFeatures.map((line, index) => <View style={styles.bullet} key={`${index}-${line}`}>
              <View style={styles.dot} /><Text style={styles.paragraph} numberOfLines={native && !allFeatures ? 3 : undefined}>{line}</Text>
            </View>) : !native && <Text style={styles.muted}>No highlights are available for this listing.</Text>}
            {native && features.length > 0 && <InlineAction icon={allFeatures ? 'chevron-up' : 'chevron-down'}
              label={allFeatures ? 'Show less' : 'Read highlights'} onPress={() => setAllFeatures((current) => !current)} />}
            {native && descriptions.length > 0 && <>
              <InlineAction icon={descriptionOpen ? 'chevron-up' : 'chevron-down'} label={descriptionOpen ? 'Hide description' : 'Read description'}
                onPress={() => setDescriptionOpen((current) => !current)} />
              {descriptionOpen && descriptions.map((line, index) => <Text key={`${index}-${line}`} style={styles.paragraph}>{readableFeature(line)}</Text>)}
            </>}
          </Section>}
          {(detailRows.length > 0 || !native) && <Section title="Specifications">
            {displayedSpecs.length ? displayedSpecs.map(({ key, value }) => <View key={key} style={styles.spec}>
              <Text style={styles.specName}>{key}</Text>
              <Text style={styles.specValue} selectable>{value}</Text>
            </View>) : <Text style={styles.muted}>No specifications are available for this listing.</Text>}
            {native && (allSpecs || detailRows.length > displayedSpecs.length) && <InlineAction icon={allSpecs ? 'chevron-up' : 'chevron-down'}
              label={allSpecs ? 'Show fewer specs' : 'All specifications'} onPress={() => setAllSpecs((current) => !current)} />}
          </Section>}
          {!native && <Section title="Description">
            {descriptions.length ? descriptions.map((line, index) => <Text key={`${index}-${line}`} style={styles.paragraph}>{line}</Text>)
              : <Text style={styles.muted}>No source description is available for this listing.</Text>}
          </Section>}
          <Section title="Customer reviews" onLayout={(event) => { reviewsOffset.current = event.nativeEvent.layout.y; }}>
            <ProductReviews productId={product.id} />
          </Section>

          <SimilarProducts product={product} />

          {!native && <DiscussedThreads productId={product.id} />}
        </View>
      </ResponsiveContainer>
    </ScrollView>

    <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      <ResponsiveContainer maxWidth={1120}>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
        <View style={styles.footerActions}>
          {!native && <>{favoriteButton}{shareButton}</>}
          <MotionPressable accessibilityRole="button" accessibilityLabel={busy === 'cart' ? 'Adding to cart' : inCart ? 'View cart' : 'Add to cart'}
            disabled={Boolean(busy)} style={styles.addButton}
            onPress={() => {
              if (inCart) { router.push('/cart'); return; }
              const conversationId = from || null;
              void run('cart', () => addToCart(product.id, { conversationId, sourceType: conversationId ? 'chat' : 'product' }),
                'This product could not be added to the cart.');
            }}>
            <Text style={styles.addLabel}>{busy === 'cart' ? 'Adding…' : inCart ? 'View Cart' : 'Add to Cart'}</Text>
          </MotionPressable>
          <MotionPressable accessibilityRole="button" onPress={() => router.push({ pathname: '/shop', params: { productId: product.id } })} style={styles.buyButton}>
            <Text style={styles.buyLabel}>Shop</Text>
          </MotionPressable>
        </View>
      </ResponsiveContainer>
    </View>
    {Platform.OS === 'android' ? <BrowseSheet title="Share product" compact visible={shareOpen} onClose={() => setShareOpen(false)}>
      <View style={styles.shareOptions}>
        <InlineAction icon="picki" label="Send to Picki" onPress={() => { setShareOpen(false); sendToPicki([product.id], [product]); }} />
        <InlineAction icon="share-social-outline" label="Share via…" onPress={openDeviceShare} />
      </View>
    </BrowseSheet> : <Modal transparent visible={shareOpen} animationType={reduceMotion ? 'none' : 'fade'} onRequestClose={() => setShareOpen(false)}
      onDismiss={() => {
        if (!nativeSharePending.current) return;
        nativeSharePending.current = false;
        shareExternally();
      }}>
      <View style={styles.shareOverlay}>
        <Pressable accessible={false} style={StyleSheet.absoluteFillObject} onPress={() => setShareOpen(false)} />
        {shareOpen ? <Reveal style={[styles.shareSheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View accessibilityViewIsModal style={styles.shareOptions}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Share product</Text>
            <InlineAction icon="picki" label="Send to Picki" onPress={() => { setShareOpen(false); sendToPicki([product.id], [product]); }} />
            <InlineAction icon="share-social-outline" label="Share via…" onPress={openDeviceShare} />
            <InlineAction icon="close-outline" label="Cancel" onPress={() => setShareOpen(false)} />
          </View>
        </Reveal> : null}
      </View>
    </Modal>}
  </AppScreen>;
}

function SimilarProducts({ product }: { product: Product }) {
  const { styles } = useProductStyles();
  const { isDesktop } = useResponsiveLayout();
  const { searchCatalog } = usePickMate();
  const [related, setRelated] = useState<Product[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const path = product.sourceFields?.categories;
  const category = path?.length ? `path:${JSON.stringify(path)}` : undefined;
  useEffect(() => {
    if (!category) return;
    let active = true;
    void searchCatalog({ category, limit: 5 }).then(({ items }) => {
      if (active) setRelated(items.filter((item) => item.id !== product.id).slice(0, 4));
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [category, product.id, searchCatalog, attempt]);

  if (!category || related?.length === 0) return null;
  return <Section title="Similar products">
    {error ? <InlineAction icon="refresh-outline" label="Retry similar products" onPress={() => {
      setError(false);
      setAttempt((value) => value + 1);
    }} /> : !related ? <Skeleton label="Loading similar products" /> : <View style={styles.similar}>
      {related.map((item) => <View key={item.id} style={[styles.similarCard, isDesktop && styles.similarCardDesktop]}>
        <ProductCard product={item} onOpen={() => router.push({ pathname: '/product/[id]', params: { id: item.id } })} />
      </View>)}
    </View>}
  </Section>;
}

function Section({ title, children, onLayout }: { title: string; children: ReactNode; onLayout?: (event: LayoutChangeEvent) => void }) {
  const { styles } = useProductStyles();
  return <View style={styles.section} onLayout={onLayout}>
    <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
    {children}
  </View>;
}

function InlineAction({ icon, label, selected, disabled, onPress }: {
  icon: IconName;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { colors, styles } = useProductStyles();
  return <MotionPressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }} disabled={disabled}
    onPress={onPress} style={[styles.inline, selected && styles.activeInline]}>
    <Icon name={icon} size={16} color={colors.brandInk} />
    <Text style={styles.inlineLabel}>{label}</Text>
  </MotionPressable>;
}

function readableFeature(value: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.replace(/^([A-Z][A-Z\s&.!?]{6,})([:–—])\s*/, (_, heading: string, marker: string) => {
    const title = heading.toLowerCase().replace(/(^|[.!?]\s+)[a-z]/g, (start) => start.toUpperCase());
    return `${title}${marker} `;
  });
}

function specificationText(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(specificationText).filter(Boolean).join(', ');
  if (typeof value === 'object') return Object.entries(value)
    .map(([key, item]) => `${key} · ${specificationText(item)}`).join(', ');
  return String(value).trim();
}

function DiscussedThreads({ productId }: { productId: string }) {
  const { colors, styles } = useProductStyles();
  const { relatedChats, selectConversation } = usePickMate();
  const [rows, setRows] = useState<RelatedChat[]>([]);
  useEffect(() => {
    let active = true;
    void relatedChats(productId).then((items) => {
      if (active) setRows(items.slice(0, 3));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [productId]);
  if (!rows.length) return null;
  return <Section title="Related Picki conversations">
    {rows.map((item) => <MotionPressable key={item.id} onPress={() => {
      void selectConversation(item.id);
      router.push({ pathname: '/ai', params: { view: 'chat' } });
    }} style={styles.thread}>
      <Text style={styles.inlineLabel} numberOfLines={1}>{conversationDisplayTitle(item)}</Text>
      <Icon name="arrow-forward-outline" size={15} color={colors.textSecondary} />
    </MotionPressable>)}
  </Section>;
}

function useProductStyles() {
  const { colors } = useDesign();
  const styles = useMemo(() => productStyles(colors), [colors]);
  return { colors, styles };
}

const productStyles = (c: DesignColors) => StyleSheet.create({
  shareOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: c.overlay },
  shareSheet: { backgroundColor: c.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, paddingHorizontal: 18, paddingTop: 17 },
  shareOptions: { gap: 8 },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: { paddingBottom: 18 },
  loading: { gap: 12, paddingVertical: 20 },
  loadingPhoto: { width: '100%', maxWidth: 480, aspectRatio: 1.4, borderRadius: radius.md },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: native ? 7 : 9, paddingBottom: native ? 5 : 7, paddingTop: native ? 0 : 7, minWidth: 0 },
  backIcon: { minWidth: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginLeft: -8 },
  headerActions: { flexDirection: 'row', marginLeft: 'auto', marginRight: -6 },
  hero: { borderRadius: radius.md, overflow: 'hidden', backgroundColor: native ? c.background : c.surface, borderWidth: native ? 0 : 1, borderColor: c.border },
  heroDesktop: { flexDirection: 'row', padding: 16, gap: 20 },
  gallery: { minWidth: 0 },
  galleryDesktop: { flex: 0.95 },
  summary: { gap: native ? 6 : 8, paddingHorizontal: native ? 1 : 13, paddingTop: native ? 15 : 13, paddingBottom: native ? 10 : 13, minWidth: 0 },
  summaryDesktop: { flex: 1.05, padding: 10, justifyContent: 'center' },
  priceRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingTop: native ? 5 : 0 },
  askPicki: { minHeight: 44, marginLeft: 'auto', paddingHorizontal: 11, borderRadius: 12, backgroundColor: c.brandSoft,
    alignItems: 'center', flexDirection: 'row', gap: 7 },
  askLabel: { color: c.brandInk, fontWeight: '700', fontSize: 13 },
  price: { fontSize: native ? 34 : 26, lineHeight: native ? 40 : 37, fontWeight: '800', color: native ? c.textStrong : c.brandInk,
    fontVariant: ['tabular-nums'], letterSpacing: -1.1 },
  brand: { fontSize: 13, fontWeight: '700', color: c.textSecondary },
  title: { fontSize: native ? 28 : 19, lineHeight: native ? 33 : 25, fontWeight: '700', color: c.textStrong, letterSpacing: native ? -0.7 : 0 },
  desktopTitle: { fontSize: 25, lineHeight: 32 },
  listingMeta: { gap: 4, flexDirection: native ? 'row' : 'column', flexWrap: 'wrap', alignItems: native ? 'center' : 'flex-start',
    justifyContent: native ? 'space-between' : 'flex-start' },
  rating: { gap: 6, minHeight: 44, flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center' },
  ratingText: { fontSize: 14, fontWeight: '700', color: c.textStrong },
  muted: { fontSize: 13, lineHeight: 18, color: c.textSecondary, flexShrink: 1 },
  sections: { gap: 10, marginTop: 10 },
  section: { paddingHorizontal: native ? 1 : 13, paddingVertical: native ? 17 : 13, gap: 12, borderRadius: native ? 0 : radius.md,
    backgroundColor: native ? c.background : c.surface, borderWidth: native ? 0 : 1, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border },
  sectionTitle: { fontSize: native ? 20 : 17, lineHeight: 24, color: c.textStrong, fontWeight: '800', letterSpacing: -0.3 },
  paragraph: { fontSize: 14, lineHeight: 21, color: c.textPrimary, flexShrink: 1 },
  bullet: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dot: { width: 5, height: 5, marginTop: 8, backgroundColor: native ? c.textSoft : c.brand, borderRadius: 3 },
  spec: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, paddingTop: 8, gap: 12 },
  specName: { flex: 0.9, fontSize: 13, lineHeight: 18, color: c.textSecondary },
  specValue: { flex: 1.3, fontSize: 14, lineHeight: 19, color: c.textStrong },
  actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  inline: { alignSelf: 'flex-start', minHeight: native ? 44 : 42, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 6, borderRadius: radius.sm },
  inlineLabel: { fontSize: 13, fontWeight: '700', color: c.brandInk, flexShrink: 1 },
  activeInline: { backgroundColor: c.brandSoft },
  similar: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
  similarCard: { width: '48%' },
  similarCardDesktop: { width: '24%' },
  thread: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  footer: { backgroundColor: c.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, paddingTop: 8 },
  footerActions: { flexDirection: 'row', alignItems: 'stretch', gap: 7 },
  footerIcon: { alignItems: 'center', justifyContent: 'center', minWidth: native ? 44 : 47, minHeight: 44, gap: 3, paddingHorizontal: 2 },
  footerIconText: { fontSize: 10, fontWeight: '600', color: c.textSecondary },
  selected: { color: c.brandInk },
  addButton: { flex: native ? 1.14 : 1, minHeight: native ? 50 : 48, backgroundColor: native ? c.brand : c.brandSoft, borderRadius: native ? 15 : 14,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: native ? 5 : 4 },
  buyButton: { flex: 1, minHeight: native ? 50 : 48, backgroundColor: native ? c.surfaceMuted : c.brand, borderRadius: native ? 15 : 14, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'center', gap: 5, paddingHorizontal: 5 },
  addLabel: { fontSize: native ? 15 : 14, fontWeight: '800', color: native ? c.brandContrast : c.brandInk, textAlign: 'center' },
  buyLabel: { flexShrink: 1, fontSize: 14, fontWeight: '700', color: native ? c.textStrong : c.brandContrast, textAlign: 'center' },
  error: { color: c.danger, fontSize: 13, marginBottom: 8 },
  notice: { color: c.success, fontSize: 13, marginBottom: 6 },
});
