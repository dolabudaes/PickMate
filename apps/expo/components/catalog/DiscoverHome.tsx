import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { displayListingTitle, displayPrice } from '../../lib/format';
import { diversifyDiscovery } from '../../lib/homeDiscovery';
import type { CatalogSearch } from '../../services/api/client';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign, type DesignColors } from '../../theme';
import type { Product } from '../../types';
import { AppScreen } from '../AppScreen';
import { Icon } from '../design/Icon';
import { MotionPressable } from '../design/Motion';
import { ProductVisual } from '../ProductVisual';
import { useResponsiveLayout } from '../responsive';
import { useRecentProducts } from '../workspace/RecentProducts';
import { CategoryPicker, ProductGrid, useCatalogMeta, usePagedProducts, useShopCards } from './Browse';

const categoryShortcuts = [
  { title: 'Speakers', category: 'Portable Bluetooth Speakers' },
  { title: 'Soundbars', category: 'Sound Bars' },
  { title: 'Headphones', category: 'Headphones & Earbuds' },
  { title: 'Desktop', category: 'Computer Speakers' },
] as const;
const feedQuery = { category: 'Speaker', sort: 'recommended' } as const;
const menuQueries = {
  'Portable Bluetooth Speakers': { category: 'Portable Bluetooth Speakers', sort: 'recommended', limit: 5 },
  'Sound Bars': { category: 'Sound Bars', sort: 'recommended', limit: 5 },
  'Headphones & Earbuds': { category: 'Headphones & Earbuds', sort: 'recommended', limit: 5 },
  'Computer Speakers': { category: 'Computer Speakers', sort: 'recommended', limit: 5 },
  popular: { category: 'Speaker', sort: 'rating_count', limit: 12 },
  budget: { category: 'Speaker', maxPrice: 100, sort: 'recommended', limit: 8 },
} as const satisfies Record<string, CatalogSearch>;
type MenuKey = keyof typeof menuQueries;
const collectionItems = [
  { title: 'Movie night', source: 'Sound Bars' },
  { title: 'Desk upgrades', source: 'Computer Speakers' },
  { title: 'Under $100', source: 'budget' },
] as const;

function openProduct(product: Product) {
  router.push({ pathname: '/product/[id]', params: { id: product.id } });
}

function openCatalog(query: CatalogSearch) {
  router.push({ pathname: '/explore', params: {
    q: '', category: query.category ?? '', sort: query.sort ?? '', maxPrice: query.maxPrice?.toString() ?? '', search: '',
  } });
}

export function DiscoverHome() {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const { width } = useResponsiveLayout();
  const collectionWidth = Math.min(226, Math.max(134, Math.floor((width - 66) / 2)));
  const { agentApi, memoryEnabled, shoppingMemories } = usePickMate();
  const { meta, metaError, retryMeta } = useCatalogMeta();
  const [categoryVisible, setCategoryVisible] = useState(false);
  const [groups, setGroups] = useState<Partial<Record<MenuKey, Product[]>>>({});
  const { data: recent } = useRecentProducts(6);
  const cards = useShopCards();
  const list = usePagedProducts(feedQuery);
  useEffect(() => {
    let active = true;
    for (const key of Object.keys(menuQueries) as MenuKey[]) {
      void agentApi.products(menuQueries[key]).then(({ items }) => {
        if (active) setGroups((current) => ({ ...current, [key]: items }));
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [agentApi]);
  const preferred = useMemo(() => new Set([
    ...(recent ?? []).map(({ product }) => product.brand),
    ...(memoryEnabled ? shoppingMemories.filter((item) => item.facet === 'brand' && item.enabled && (item.userConfirmed || item.sourceType === 'explicit'))
      .map((item) => item.value) : []),
  ].map((brand) => brand.trim().toLowerCase()).filter(Boolean)), [memoryEnabled, recent, shoppingMemories]);
  const trending = useMemo(() => diversifyDiscovery((groups.popular ?? []).filter((product) => product.imageUrls.length > 0), new Set()).slice(0, 5), [groups.popular]);
  const page = useMemo(() => list.page && {
    ...list.page,
    items: diversifyDiscovery(list.page.items.filter((item, index) => index >= 24 || !trending.some((product) => product.id === item.id)), preferred),
  }, [list.page, preferred, trending]);
  const paths = meta?.taxonomy ?? [];
  const usedPhotos = new Set(trending.map(({ id }) => id));
  const shortcutPhotos = new Map(categoryShortcuts.map(({ category }) => [category, choosePhoto(category)]));
  const collectionPhotos = new Map(collectionItems.map(({ source }) => {
    const primary = choosePhoto(source);
    const secondary = primary && choosePhoto(source, primary.id);
    return [source, [primary, secondary].filter((photo): photo is Product => Boolean(photo))];
  }));

  function choosePhoto(key: MenuKey, exclude?: string) {
    const photos = (groups[key] ?? []).filter(({ id, imageUrls }) => id !== exclude && imageUrls.length > 0);
    const photo = photos.find(({ id }) => !usedPhotos.has(id)) ?? photos[0];
    if (photo) usedPhotos.add(photo.id);
    return photo;
  }

  const header = <View style={s.header}>
    <MotionPressable accessibilityRole='button' accessibilityLabel='Search products' style={s.search}
      onPress={() => router.push({ pathname: '/explore', params: { search: '1', q: '' } })}>
      <Icon name='search' size={20} color={colors.textPrimary} />
      <Text style={s.searchText}>Search products</Text>
    </MotionPressable>
    <View style={s.section}>
      <View style={s.sectionTitle}>
        <Text accessibilityRole='header' style={s.title}>Shop by category</Text>
        <MotionPressable accessibilityRole='button' accessibilityLabel='All categories' style={s.endLink} onPress={() => setCategoryVisible(true)}>
          <Text style={s.endLabel}>View all</Text>
          <Icon name='chevron-forward' size={15} color={colors.textSoft} />
        </MotionPressable>
      </View>
      <View style={s.categoryRow}>
        {categoryShortcuts.map(({ category, title }) => {
          const product = shortcutPhotos.get(category);
          return <MotionPressable key={category} accessibilityRole='button' accessibilityLabel={`Browse ${title}`}
            style={s.category} onPress={() => openCatalog({ category })}>
            <View style={s.categoryPhoto}>{product && <ProductVisual product={product} retail />}</View>
            <Text style={s.categoryTitle} numberOfLines={1}>{title}</Text>
          </MotionPressable>;
        })}
      </View>
    </View>
    <View style={s.section}>
      <Text accessibilityRole='header' style={s.title}>Featured collections</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail} accessibilityLabel='Featured collections'>
        {collectionItems.map(({ title, source }, index) => {
          const photos = collectionPhotos.get(source) ?? [];
          return <MotionPressable key={title} accessibilityRole='link' accessibilityLabel={title} onPress={() => openCatalog(menuQueries[source])}
            style={[s.collection, { width: collectionWidth }, index === 1 ? s.collectionMuted : index === 2 ? s.collectionBudget : undefined]}>
            <View style={s.collectionPhoto}>
              {photos.map((product, photoIndex) => <View key={product.id} style={photoIndex ? s.collectionAccentPhoto : s.collectionMainPhoto}>
                <ProductVisual product={product} retail />
              </View>)}
            </View>
            <View style={s.collectionCopy}>
              <Text numberOfLines={2} style={s.collectionTitle}>{title}</Text>
            </View>
          </MotionPressable>;
        })}
      </ScrollView>
    </View>
    {trending.length > 0 && <View style={s.section}>
      <View style={s.sectionTitle}>
        <Text accessibilityRole='header' style={s.title}>Trending</Text>
        <MotionPressable accessibilityRole='link' accessibilityLabel='See all trending products' style={s.endLink} onPress={() => openCatalog(menuQueries.popular)}>
          <Text style={s.endLabel}>View all</Text>
          <Icon name='chevron-forward' size={15} color={colors.textSoft} />
        </MotionPressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
        {trending.map((product) => <MotionPressable key={product.id} accessibilityRole='link' accessibilityLabel={`View ${displayListingTitle(product)}`}
          style={s.trending} onPress={() => openProduct(product)}>
          <View style={s.tilePhoto}><ProductVisual product={product} retail /></View>
          <Text style={s.tileTitle} numberOfLines={2}>{displayListingTitle(product)}</Text>
          <Text style={s.tilePrice}>{displayPrice(product)}</Text>
        </MotionPressable>)}
      </ScrollView>
    </View>}
    {recent?.length ? <View style={s.section}>
      <Text accessibilityRole='header' style={s.title}>Recently viewed</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
        {recent.map(({ product }) => <MotionPressable key={product.id} accessibilityRole='link' accessibilityLabel={`View ${displayListingTitle(product)}`} style={s.recent}
          onPress={() => openProduct(product)}>
          <View style={s.recentPhoto}><ProductVisual product={product} retail /></View>
          <Text style={s.tileTitle} numberOfLines={2}>{displayListingTitle(product)}</Text>
        </MotionPressable>)}
      </ScrollView>
    </View> : null}
    <View style={s.sectionTitle}>
      <Text accessibilityRole='header' style={s.title}>For you</Text>
    </View>
    {cards.warning ? <Text accessibilityRole='alert' style={s.error}>{cards.warning}</Text> : null}
  </View>;
  return <AppScreen padded={false}>
    <ProductGrid list={{ ...list, page }} header={header} render={cards.render} />
    <CategoryPicker visible={categoryVisible} entries={paths} selected='' failure={metaError} onRetry={retryMeta}
      onClose={() => setCategoryVisible(false)} onSelect={(category) => openCatalog({ category })} />
  </AppScreen>;
}

const styles = (c: DesignColors) => StyleSheet.create({
  header: { gap: 24 }, search: { minHeight: 48, borderRadius: 15, paddingHorizontal: 14, flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: c.surfaceMuted },
  searchText: { fontSize: 16, color: c.textSecondary, flexShrink: 1 },
  categoryRow: { flexDirection: 'row', gap: 9, justifyContent: 'space-between' },
  category: { flex: 1, alignItems: 'center', gap: 7, minWidth: 0 },
  categoryPhoto: { width: '100%', maxWidth: 98, aspectRatio: 1.08, backgroundColor: c.surfaceMuted, borderRadius: 14, overflow: 'hidden' },
  categoryTitle: { fontSize: 12, fontWeight: '600', color: c.textStrong, textAlign: 'center' },
  section: { gap: 10 }, sectionTitle: { minHeight: 29, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flexShrink: 1, color: c.textStrong, fontWeight: '700', fontSize: 25, letterSpacing: -0.65 },
  endLink: { minHeight: 44, marginVertical: -7, flexDirection: 'row', gap: 3, alignItems: 'center' },
  endLabel: { color: c.textSecondary, fontWeight: '600', fontSize: 13 },
  rail: { gap: 10, alignItems: 'flex-start' },
  collection: { minHeight: 146, borderRadius: 17, backgroundColor: c.surfaceWarm, overflow: 'hidden' },
  collectionMuted: { backgroundColor: c.surfaceMuted }, collectionBudget: { backgroundColor: c.brandSoft },
  collectionPhoto: { height: 104, flexDirection: 'row', alignItems: 'flex-end', margin: 6, marginBottom: 0, gap: 3, overflow: 'hidden' },
  collectionMainPhoto: { flex: 1.35, height: '100%', borderRadius: 11, overflow: 'hidden' },
  collectionAccentPhoto: { flex: 0.85, height: '77%', borderRadius: 11, overflow: 'hidden' },
  collectionCopy: { minHeight: 47, flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 5, paddingHorizontal: 11 },
  collectionTitle: { flex: 1, minWidth: 0, color: c.textStrong, fontSize: 18, lineHeight: 22, letterSpacing: -0.4, fontWeight: '700' },
  trending: { width: 125, gap: 4 }, tilePhoto: { width: '100%', aspectRatio: 1.04, backgroundColor: c.surfaceMuted, borderRadius: 15, overflow: 'hidden' },
  tileTitle: { color: c.textStrong, fontSize: 13, lineHeight: 17, fontWeight: '600' },
  tilePrice: { color: c.textStrong, fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
  recent: { width: 79, gap: 5 }, recentPhoto: { width: 76, height: 66, backgroundColor: c.surfaceMuted, borderRadius: 13, overflow: 'hidden' },
  error: { color: c.danger, fontSize: 13 },
});
