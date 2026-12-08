import { Icon as UiIcon } from '../../components/design/Icon';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppScreen } from '../../components/AppScreen';
import {
  BrowseChip, CategoryPicker, CategoryRail, ProductGrid, SearchBar, useCatalogMeta, usePagedProducts,
  useSearchHistory, useSearchSuggestions, useShopCards,
} from '../../components/catalog/Browse';
import { DiscoverHome } from '../../components/catalog/DiscoverHome';
import { MotionPressable } from '../../components/design/Motion';
import { useRecentProducts } from '../../components/workspace/RecentProducts';
import { diversifyDiscovery } from '../../lib/homeDiscovery';
import type { CatalogSearch } from '../../services/api/client';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign, type DesignColors } from '../../theme';

const themes = [
  { value: 'all', label: 'For you', query: { category: 'Speaker', sort: 'recommended' } },
  { value: 'rated', label: 'Top rated', query: { category: 'Speaker', sort: 'rating_count', minRating: 4.5 } },
  { value: 'cinema', label: 'Home cinema', query: { category: 'Sound Bars', sort: 'recommended' } },
  { value: 'desktop', label: 'Desktop audio', query: { category: 'Computer Speakers', sort: 'recommended' } },
  { value: 'budget', label: 'Under $100', query: { category: 'Speaker', maxPrice: 100, sort: 'recommended' } },
] as const satisfies ReadonlyArray<{ value: string; label: string; query: CatalogSearch }>;
type Theme = (typeof themes)[number]['value'];
const native = Platform.OS !== 'web';

export default function HomeScreen() {
  return native ? <DiscoverHome /> : <LegacyHome />;
}

function LegacyHome() {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const { shoppingMemories, memoryEnabled } = usePickMate();
  const [text, setText] = useState('');
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>('all');
  const { meta, metaError, retryMeta } = useCatalogMeta();
  const { entries, remember } = useSearchHistory();
  const suggestions = useSearchSuggestions(text, true);
  const { data: recent } = useRecentProducts(6);
  const cards = useShopCards();
  const selected = themes.find((item) => item.value === theme)!;
  const products = usePagedProducts(selected.query);
  const paths = meta?.taxonomy ?? [];
  const leadingBrands = useMemo(() => new Set([
    ...(recent ?? []).map((item) => item.product.brand),
    ...(memoryEnabled ? shoppingMemories.filter((item) => item.facet === 'brand' && item.enabled && (item.userConfirmed || item.sourceType === 'explicit'))
      .map((item) => item.value) : []),
  ].map((value) => value.trim().toLowerCase()).filter(Boolean)), [memoryEnabled, recent, shoppingMemories]);
  const page = products.page;
  const personalPage = useMemo(() => page && {
    ...page, items: diversifyDiscovery(page.items, theme === 'all' ? leadingBrands : new Set<string>()),
  }, [leadingBrands, page, theme]);

  function search(value: string) {
    const q = value.trim();
    if (q) remember(q);
    router.push({ pathname: '/explore', params: q ? { q } : {} });
  }
  function browse(value: string) {
    router.push({ pathname: '/explore', params: value ? { category: value } : {} });
  }

  const header = <View style={s.header}>
    <SearchBar value={text} onChange={setText} onSearch={search} history={entries} />
    {suggestions.length > 0 && <View style={s.suggestions}>
      {suggestions.slice(0, 3).map((item) => <MotionPressable key={item} onPress={() => search(item)} accessibilityRole='button' style={s.suggestion}>
        <UiIcon name='search-outline' size={14} color={colors.textSoft} /><Text numberOfLines={1} style={s.suggestionText}>{item}</Text>
      </MotionPressable>)}
    </View>}
    <CategoryRail paths={paths} onSelect={browse} onAll={() => setCategoriesOpen(true)} />
    <View style={s.feedTitle}>
      <Text accessibilityRole='header' style={s.section}>Discover</Text>
      <Text style={s.caption}>Catalog prices</Text>
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.themes} accessibilityLabel='Featured collections'>
      {themes.map((item) => <BrowseChip key={item.value} label={item.label} active={theme === item.value} onPress={() => setTheme(item.value)} />)}
    </ScrollView>
    {cards.warning ? <Text accessibilityRole='alert' style={s.error}>{cards.warning}</Text> : null}
  </View>;

  return <AppScreen padded={false}>
    <ProductGrid list={{ ...products, page: personalPage }} header={header} render={cards.render} />
    <CategoryPicker visible={categoriesOpen} entries={paths} selected='' failure={metaError} onRetry={retryMeta}
      onClose={() => setCategoriesOpen(false)} onSelect={browse} />
  </AppScreen>;
}

function styles(c: DesignColors) {
  return StyleSheet.create({
    header: { gap: 10 },
    suggestions: { backgroundColor: c.surface, borderRadius: 10 },
    suggestion: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 9 },
    suggestionText: { flex: 1, color: c.textPrimary, fontSize: 14 },
    themes: { gap: 6, alignItems: 'center' },
    feedTitle: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 7, marginTop: 6 },
    section: { color: c.textStrong, fontSize: 25, letterSpacing: -0.75, fontWeight: '800' },
    caption: { color: c.textSecondary, fontSize: 11, lineHeight: 16 }, error: { color: c.danger, fontSize: 14 },
  });
}
