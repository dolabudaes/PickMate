import { Icon } from './design/Icon';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { displayTitle } from '../lib/format';
import { usePickMate } from '../store/PickMateStore';
import { radius, useDesign } from '../theme';
import type { Product } from '../types';
import { BrowseSheet, usePagedProducts } from './catalog/Browse';
import { MotionPressable } from './design/Motion';
import { ProductVisual } from './ProductVisual';
import { Action } from './workspace/Workspace';

export type OwnedProductReference = { id: string; title: string; url?: string; productId?: string };

const sources = ['Cart', 'Favorites', 'Recent', 'Catalog', 'Owned'] as const;
type ProductSource = typeof sources[number];

type Choice = { catalogId: string; title: string; product?: Product } | OwnedProductReference;

export function PickiProductPicker({ selected, ownedReference, onToggle, onOwned, onClose, allowOwned = true }: {
  selected: string[];
  ownedReference?: OwnedProductReference;
  onToggle: (id: string, product?: Product) => void;
  onOwned: (reference?: OwnedProductReference) => void;
  onClose: () => void;
  allowOwned?: boolean;
}) {
  const { colors } = useDesign();
  const { agentApi, cart, savedPicks } = usePickMate();
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<ProductSource>(cart.length ? 'Cart' : savedPicks.length ? 'Favorites' : 'Catalog');
  const [term, setTerm] = useState('');
  const [owned, setOwned] = useState<Choice[]>();
  const [ownedError, setOwnedError] = useState('');
  const [recent, setRecent] = useState<Choice[]>();
  const [recentError, setRecentError] = useState(false);
  const params = useMemo(() => ({ q: source === 'Catalog' ? term : '' }), [source, term]);
  const catalog = usePagedProducts(params);
  const searching = query.trim() !== term || (!catalog.page && !catalog.firstError);

  useEffect(() => {
    const debounce = setTimeout(() => setTerm(query.trim()), 220);
    return () => clearTimeout(debounce);
  }, [query]);

  useEffect(() => {
    if (!allowOwned) return;
    let active = true;
    void agentApi.listOwnedProducts().then((products) => {
      if (!active) return;
      setOwned(products.map((item) => {
        const title = [item.name, item.model].filter(Boolean).join(' · ');
        return { id: item.id, title, url: item.product_url || undefined, productId: item.catalog_product_id || undefined };
      }));
    }).catch(() => { if (active) setOwnedError('Couldn’t load your owned products. Reopen this panel to try again.'); });
    return () => { active = false; };
  }, [agentApi, allowOwned]);

  useEffect(() => {
    if (source !== 'Recent') return;
    let live = true;
    setRecentError(false);
    void agentApi.recentlyViewed().then((rows) => {
      if (live) setRecent(rows.map(({ product }) => ({ catalogId: product.id, title: displayTitle(product), product })));
    }).catch(() => { if (live) setRecentError(true); });
    return () => { live = false; };
  }, [agentApi, source]);

  const matches = (catalog.page?.items ?? []).map((product) => ({ catalogId: product.id, title: displayTitle(product), product }));
  const personal = (source === 'Cart' ? cart : savedPicks).map((item) => ({
    catalogId: item.productId, title: item.product ? displayTitle(item.product) : item.title, product: item.product,
  }));
  const choices = source === 'Catalog' ? matches : (source === 'Owned' ? owned ?? [] : source === 'Recent' ? recent ?? [] : personal)
    .filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase()));
  const catalogPending = source === 'Catalog' && searching;

  return <BrowseSheet visible title="Attach products" onClose={onClose}
    footer={<Action label="Done" primary onPress={onClose} />}>
    <View style={styles.sources}>
      {sources.filter((item) => allowOwned || item !== 'Owned').map((item) => <MotionPressable key={item} accessibilityRole="button" accessibilityState={{ selected: source === item }}
        onPress={() => { setQuery(''); setSource(item); }} style={[styles.source, { backgroundColor: source === item ? colors.brandSoft : colors.surfaceMuted }]}>
        <Text style={[styles.sourceLabel, { color: source === item ? colors.brandInk : colors.textStrong }]}>{item}</Text>
      </MotionPressable>)}
    </View>
    <TextInput value={query} onChangeText={setQuery} accessibilityLabel="Search products to attach"
      placeholder={source === 'Catalog' ? 'Search the product catalog' : `Filter ${source.toLowerCase()}`} placeholderTextColor={colors.textSecondary} autoCorrect={false}
      returnKeyType="search" onSubmitEditing={() => setTerm(query.trim())}
      style={[styles.search, { color: colors.textStrong, backgroundColor: colors.surfaceMuted }]} />
    <FlatList data={catalogPending && term !== query.trim() ? [] : choices} keyExtractor={choiceKey}
      keyboardShouldPersistTaps="handled" onEndReachedThreshold={0.35}
      onEndReached={source === 'Catalog' && catalog.page?.more && !catalog.pageError && !searching ? catalog.loadMore : undefined}
      ListEmptyComponent={source === 'Recent' && recentError ? <Text accessibilityLiveRegion='polite' style={[styles.empty, { color: colors.danger }]}>Couldn’t load recently viewed products.</Text> :
        source === 'Owned' && ownedError ? <Text accessibilityLiveRegion="polite" style={[styles.empty, { color: colors.danger }]}>{ownedError}</Text> :
        (catalogPending || source === 'Owned' && !owned || source === 'Recent' && !recent) ? <ActivityIndicator color={colors.brand} style={styles.loading} /> : source === 'Catalog' && catalog.firstError ?
        <Action label="Retry catalog search" onPress={catalog.retry} /> : <Text style={[styles.empty, { color: colors.textSecondary }]}>No products found.</Text>}
      ListFooterComponent={source === 'Catalog' && catalog.loadingMore ? <ActivityIndicator color={colors.brand} style={styles.loading} /> : source === 'Catalog' && catalog.pageError ?
        <Action label="Retry loading products" onPress={() => void catalog.loadMore()} /> : null}
      renderItem={({ item }) => {
        const checked = 'catalogId' in item ? selected.includes(item.catalogId) : ownedReference?.id === item.id;
        return <MotionPressable accessibilityRole="checkbox" accessibilityLabel={item.title} accessibilityState={{ checked }}
          onPress={() => 'catalogId' in item ? onToggle(item.catalogId, item.product) : onOwned(checked ? undefined : item)}
          style={[styles.row, { borderColor: colors.border }]}>
          {'catalogId' in item && item.product ? <ProductVisual product={item.product} size={42} compact /> :
            <View style={[styles.thumb, { backgroundColor: colors.surfaceMuted }]}><Icon name="cube-outline" size={19} color={colors.textSecondary} /></View>}
          <Text numberOfLines={2} style={[styles.title, { color: colors.textStrong }]}>{item.title}</Text>
          <Icon name={checked ? 'checkbox' : 'square-outline'} size={22} color={checked ? colors.brandInk : colors.textSecondary} />
        </MotionPressable>;
      }} />
  </BrowseSheet>;
}

function choiceKey(item: Choice) {
  return 'catalogId' in item ? `catalog:${item.catalogId}` : `owned:${item.id}`;
}

const styles = StyleSheet.create({
  sources: { flexDirection: 'row', gap: 5, marginBottom: 8 },
  source: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 42, borderRadius: radius.md },
  sourceLabel: { fontSize: 12, fontWeight: '600' },
  search: { minHeight: 46, fontSize: 16, paddingHorizontal: 12, borderRadius: radius.md },
  row: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 3 },
  thumb: { width: 42, height: 42, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '600' },
  loading: { paddingVertical: 14 },
  empty: { fontSize: 14, paddingVertical: 14 },
});
