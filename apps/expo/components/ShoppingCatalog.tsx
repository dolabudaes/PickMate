import { Icon as UiIcon } from './design/Icon';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { displayListingTitle, displayTitle } from '../lib/format';
import type { CatalogSearch } from '../services/api/client';
import { usePickMate } from '../store/PickMateStore';
import { useDesign, type DesignColors } from '../theme';
import { BrowseChip, BrowseSheet, CategoryPicker, CategoryRail, ProductGrid, SearchBar, useCatalogMeta, usePagedProducts, useSearchHistory,
  useSearchSuggestions, useShopCards } from './catalog/Browse';
import { MotionPressable } from './design/Motion';
import { Action, messageFor } from './workspace/Workspace';

const sorts = [
  ['recommended', 'Recommended'], ['rating_count', 'Most ratings'], ['rating', 'Top rated'],
  ['price_low', 'Price: low to high'], ['price_high', 'Price: high to low'],
] as const;
type Sort = typeof sorts[number][0];
type Filters = { brand: string; min: string; max: string; minRating: number | null; specKey: string; specValue: string; sort: Sort };
const defaults: Filters = { brand: '', min: '', max: '', minRating: null, specKey: '', specValue: '', sort: 'recommended' };
const normalizeSort = (value: string) => sorts.find(([key]) => key === value)?.[0] ?? 'recommended';
const native = Platform.OS !== 'web';

export function ShoppingCatalog({ query, category, initialSort, initialMaxPrice = '', openSearch = false }: {
  query: string; category: string; initialSort: string; initialMaxPrice?: string; openSearch?: boolean;
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const { compareIds, compareSelection, toggleCompare, getProduct } = usePickMate();
  const [text, setText] = useState(query);
  const [searching, setSearching] = useState(openSearch);
  const [filters, setFilters] = useState<Filters>(() => ({ ...defaults, sort: normalizeSort(initialSort), max: initialMaxPrice }));
  const [draft, setDraft] = useState(filters);
  const [brandSearch, setBrandSearch] = useState('');
  const [specSearch, setSpecSearch] = useState('');
  const [specificationsExpanded, setSpecificationsExpanded] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const comparisonPending = useRef(false);
  const [compareError, setCompareError] = useState('');
  const { entries, remember, clear } = useSearchHistory();
  const { meta, metaError, retryMeta } = useCatalogMeta();
  const suggestions = useSearchSuggestions(text, native ? searching || openSearch : text.trim() !== query);
  const cards = useShopCards(!native);
  const paths = meta?.taxonomy ?? [];
  const activeCategory = paths.find((item) => item.value === category);
  const params = useMemo<CatalogSearch>(() => ({ q: query, category, brand: filters.brand, sort: filters.sort,
    minPrice: filters.min ? Number(filters.min) : null, maxPrice: filters.max ? Number(filters.max) : null,
    minRating: filters.minRating, specKey: filters.specKey, specValue: filters.specValue }), [category, filters, query]);
  const list = usePagedProducts(params);
  const activeFilterCount = Number(Boolean(filters.min || filters.max)) + Number(Boolean(filters.brand)) + Number(Boolean(filters.minRating)) + Number(Boolean(filters.specKey));
  const hasFilters = Boolean(activeFilterCount || category || filters.sort !== 'recommended' || query);
  const validation = validateRange(draft);
  const brands = (meta?.brands ?? []).filter((brand) => brand.toLowerCase().includes(brandSearch.trim().toLowerCase()))
    .slice(0, native && !brandSearch.trim() ? 6 : 12);
  const specs = (meta?.specification_keys ?? []).filter((spec) => spec.toLowerCase().includes(specSearch.trim().toLowerCase())).slice(0, 12);

  useEffect(() => { setText(query); if (query) remember(query); }, [query, remember]);
  useEffect(() => { setFilters((old) => ({ ...old, sort: normalizeSort(initialSort), max: initialMaxPrice })); }, [initialMaxPrice, initialSort]);
  useEffect(() => { if (openSearch) setSearching(true); }, [openSearch]);

  function submitSearch(value: string) {
    const next = value.trim().slice(0, 160);
    setText(next);
    setSearching(false);
    Keyboard.dismiss();
    if (query !== next || openSearch) router.setParams({ q: next, search: '' });
    else if (next) remember(next);
  }

  function cancelSearch() {
    Keyboard.dismiss();
    setSearching(false);
    setText(query);
    if (openSearch) router.setParams({ search: '' });
  }

  function clearAll() {
    setFilters(defaults);
    setText('');
    router.setParams({ q: '', category: '', sort: '', maxPrice: '' });
  }

  function openFilters() {
    setDraft(filters);
    setBrandSearch('');
    setSpecSearch('');
    setSpecificationsExpanded(Boolean(filters.specKey));
    setFiltersOpen(true);
  }

  async function compare() {
    if (comparisonPending.current || compareIds.length < 2) return;
    comparisonPending.current = true;
    setComparing(true);
    setCompareError('');
    try { await compareSelection(compareIds); }
    catch (failure) { setCompareError(messageFor(failure)); }
    finally { comparisonPending.current = false; setComparing(false); }
  }

  const heading = query ? `Results for “${query}”` : activeCategory?.label ?? (category.startsWith('path:') ? 'Category products' : category || 'Explore');
  const header = <View style={s.stack}>
    {!native && <SearchBar value={text} onChange={setText} onSearch={submitSearch} history={entries} />}
    {!native && suggestions.length > 0 && <View style={s.suggestions}>
      {suggestions.slice(0, 3).map((name) => <MotionPressable accessibilityRole='button' key={name} onPress={() => submitSearch(name)} style={s.suggestion}>
        <UiIcon name='search-outline' size={14} color={colors.textSecondary} />
        <Text numberOfLines={1} style={s.hintName}>{name}</Text>
      </MotionPressable>)}
    </View>}
    {!native && <CategoryRail paths={paths} selected={category} onSelect={(value) => router.setParams({ category: value })} onAll={() => setCategoriesOpen(true)} />}
    {!native && <View style={s.bar}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>
        {sorts.map(([id, label]) => <BrowseChip key={id} label={label} active={filters.sort === id}
          onPress={() => setFilters((old) => ({ ...old, sort: id }))} />)}
      </ScrollView>
      <BrowseChip label={activeFilterCount ? `Filters (${activeFilterCount})` : 'Filters'} icon='options-outline' onPress={openFilters} />
    </View>}
    <View style={s.result}>
      <View style={s.copy}>
        <Text accessibilityRole='header' style={s.heading} numberOfLines={native ? 2 : undefined}>{heading}</Text>
        {(list.page || !native) && <Text accessibilityLiveRegion='polite' style={s.caption}>
          {list.page ? `${list.page.total.toLocaleString()} products` : 'Catalog prices'}
        </Text>}
      </View>
      {!native && hasFilters ? <Action label='Clear all' onPress={clearAll} /> : null}
    </View>
    {native && <View style={s.catalogBar}>
      <MotionPressable accessibilityRole='button' accessibilityLabel='Browse all categories'
        onPress={() => setCategoriesOpen(true)} style={s.toolbarButton}>
        <Text style={s.toolbarLabel}>Categories</Text>
        <UiIcon name='chevron-down' size={13} color={colors.textSecondary} />
      </MotionPressable>
      <View style={s.toolbar}>
        <MotionPressable accessibilityRole='button' accessibilityLabel='Sort products' onPress={() => setSortOpen(true)} style={s.toolbarButton}>
          <Text style={s.toolbarLabel}>Sort</Text>
          <UiIcon name='chevron-down' size={13} color={colors.textSecondary} />
        </MotionPressable>
        <MotionPressable accessibilityRole='button' accessibilityLabel={activeFilterCount ? `Filters (${activeFilterCount})` : 'Filters'}
          onPress={openFilters} style={[s.toolbarButton, activeFilterCount > 0 && s.toolbarActive]}>
          <UiIcon name='options-outline' size={17} color={activeFilterCount ? colors.brandInk : colors.textPrimary} />
          <Text style={[s.toolbarLabel, activeFilterCount > 0 && s.toolbarActiveLabel]}>{activeFilterCount ? `Filters · ${activeFilterCount}` : 'Filters'}</Text>
        </MotionPressable>
      </View>
    </View>}
    {!native && compareIds.length > 0 && <View style={s.compare}>
      <View style={s.copy}>
        <Text style={s.label}>{compareIds.length} selected</Text>
        <View style={s.chips}>{compareIds.map((id) => {
          const item = getProduct(id);
          const label = item ? (native ? displayListingTitle(item) : displayTitle(item)) : id;
          return <BrowseChip key={id} label={label} accessibilityLabel={`Remove ${label} from comparison`}
            icon='close' onPress={() => toggleCompare(id)} />;
        })}</View>
      </View>
      <Action label={comparing ? 'Opening comparison…' : 'Compare products'} primary disabled={comparing || compareIds.length < 2} onPress={() => void compare()} />
    </View>}
    {compareError || cards.warning ? <Text accessibilityRole='alert' style={s.error}>{compareError || cards.warning}</Text> : null}
  </View>;

  const showSearch = native && (searching || openSearch);
  const searchItems = text.trim() ? suggestions : entries;
  return <>
    {native && <View style={s.nativeSearchRow}>
      <View style={s.searchField}><SearchBar value={text} onChange={setText} onSearch={submitSearch}
        onFocus={() => setSearching(true)} autoFocus={openSearch} /></View>
      {showSearch && <MotionPressable accessibilityRole='button' onPress={cancelSearch} style={s.cancelSearch}>
        <Text style={s.cancelLabel}>Cancel</Text>
      </MotionPressable>}
    </View>}
    {showSearch ? <ScrollView keyboardShouldPersistTaps='handled' contentContainerStyle={s.searchPage}>
      {searchItems.length > 0 && <>
        <View style={s.searchPageTitle}>
          <Text accessibilityRole='header' style={s.heading}>{text.trim() ? 'Suggestions' : 'Recent searches'}</Text>
          {!text.trim() && <MotionPressable accessibilityRole='button' onPress={clear} style={s.cancelSearch}><Text style={s.cancelLabel}>Clear</Text></MotionPressable>}
        </View>
        {searchItems.map((name) => <MotionPressable key={name} accessibilityRole='button' onPress={() => submitSearch(name)} style={s.searchResultLine}>
          <UiIcon name={text.trim() ? 'search-outline' : 'time-outline'} size={19} color={colors.textSecondary} />
          <Text style={s.hintName} numberOfLines={2}>{name}</Text>
        </MotionPressable>)}
      </>}
      {!text.trim() && <MotionPressable accessibilityRole='button' onPress={() => {
        cancelSearch();
        setCategoriesOpen(true);
      }} style={s.categoryLine}>
        <UiIcon name='grid-outline' size={17} color={colors.textPrimary} /><Text style={s.categoryLabel}>Browse all categories</Text>
        <UiIcon name='chevron-forward' size={17} color={colors.textSoft} />
      </MotionPressable>}
    </ScrollView> : <ProductGrid list={list} header={header} render={cards.render} />}
    <CategoryPicker visible={categoriesOpen} entries={paths} selected={category} failure={metaError} onRetry={retryMeta}
      onClose={() => setCategoriesOpen(false)} onSelect={(value) => router.setParams({ category: value })} />
    {native && <BrowseSheet title='Sort by' contentHeight={320} visible={sortOpen} onClose={() => setSortOpen(false)}>
      <View>
        {sorts.map(([id, label]) => <MotionPressable key={id} accessibilityRole='radio' accessibilityState={{ checked: filters.sort === id }}
          style={s.sortOption} onPress={() => { setFilters((old) => ({ ...old, sort: id })); setSortOpen(false); }}>
          <Text style={s.sortLabel}>{label}</Text>
          {filters.sort === id && <UiIcon name='checkmark' size={20} color={colors.brandInk} />}
        </MotionPressable>)}
      </View>
    </BrowseSheet>}
    <BrowseSheet title='Filters' visible={filtersOpen} onClose={() => setFiltersOpen(false)} footer={
      <View style={s.actions}>
        {!native && entries.length > 0 && <Action label='Clear search history' onPress={clear} />}
        <Action label='Reset filters' onPress={() => setDraft({ ...defaults, sort: filters.sort })} />
        <Action label='Apply filters' primary disabled={Boolean(validation)} onPress={() => {
          Keyboard.dismiss();
          setFilters({ ...draft, brand: draft.brand.trim(), specValue: draft.specValue.trim(), min: draft.min.trim(), max: draft.max.trim() });
          setFiltersOpen(false);
        }} />
      </View>}
    >
      <ScrollView keyboardShouldPersistTaps='handled' contentContainerStyle={s.filterBody}>
        {native && hasFilters && <Action label='Clear all' onPress={() => { clearAll(); setFiltersOpen(false); }} />}
        <Text style={s.label}>Price range · USD</Text>
        <View style={s.actions}>
          <TextInput accessibilityLabel='Minimum price' inputMode='decimal' placeholder='Minimum' placeholderTextColor={colors.textSoft}
            value={draft.min} onChangeText={(min) => setDraft({ ...draft, min })} style={[s.input, s.number]} />
          <TextInput accessibilityLabel='Maximum price' inputMode='decimal' placeholder='Maximum' placeholderTextColor={colors.textSoft}
            value={draft.max} onChangeText={(max) => setDraft({ ...draft, max })} style={[s.input, s.number]} />
        </View>
        {validation && <Text accessibilityRole='alert' style={s.error}>{validation}</Text>}
        <Text style={s.label}>Customer rating</Text>
        <View style={s.chips}>
          <BrowseChip label='Any rating' active={draft.minRating == null} onPress={() => setDraft({ ...draft, minRating: null })} />
          {[4.5, 4, 3].map((rating) => <BrowseChip key={rating} label={`${rating}+ stars`} active={draft.minRating === rating}
            onPress={() => setDraft({ ...draft, minRating: rating })} />)}
        </View>
        <Text style={s.label}>Brand</Text>
        <TextInput accessibilityLabel='Find a brand' placeholder='Find a brand' placeholderTextColor={colors.textSoft} value={brandSearch}
          maxLength={160} onChangeText={setBrandSearch} style={s.input} />
        <View style={s.chips}>
          {draft.brand && !brands.includes(draft.brand) && <BrowseChip label={draft.brand} active onPress={() => setDraft({ ...draft, brand: '' })} icon='close' />}
          {brands.map((brand) => <BrowseChip key={brand} label={brand} active={draft.brand === brand}
            onPress={() => setDraft({ ...draft, brand: draft.brand === brand ? '' : brand })} />)}
        </View>
        {brandSearch.trim() && brands.length === 0 && <Text style={s.caption}>No matching catalog brands</Text>}
        {native ? <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: specificationsExpanded }}
          onPress={() => setSpecificationsExpanded((expanded) => !expanded)} style={s.specificationDisclosure}>
          <Text style={s.label}>Specifications</Text>
          <UiIcon name={specificationsExpanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} />
        </MotionPressable> : <Text style={s.label}>Specifications</Text>}
        {(!native || specificationsExpanded) && <>
          <TextInput accessibilityLabel='Find a specification' placeholder='Find a specification' placeholderTextColor={colors.textSoft}
            value={specSearch} maxLength={100} onChangeText={setSpecSearch} style={s.input} />
          <View style={s.chips}>
            {draft.specKey && !specs.includes(draft.specKey) && <BrowseChip label={draft.specKey} active icon='close'
              onPress={() => setDraft({ ...draft, specKey: '', specValue: '' })} />}
            {specs.map((specKey) => <BrowseChip key={specKey} label={specKey} active={draft.specKey === specKey}
              onPress={() => setDraft({ ...draft, specValue: '', specKey: draft.specKey === specKey ? '' : specKey })} />)}
          </View>
          {specSearch.trim() && specs.length === 0 && <Text style={s.caption}>No matching catalog specifications</Text>}
          {draft.specKey && <TextInput accessibilityLabel={`${draft.specKey} value`} placeholder='Any listed value' placeholderTextColor={colors.textSoft}
            value={draft.specValue} onChangeText={(specValue) => setDraft({ ...draft, specValue })} maxLength={100} style={s.input} />}
        </>}
        {native && entries.length > 0 && <Action label='Clear search history' onPress={clear} />}
      </ScrollView>
    </BrowseSheet>
  </>;
}

function validateRange({ min, max }: Filters) {
  const low = min.trim();
  const high = max.trim();
  const decimal = /^(?:\d{1,8}(?:\.\d{0,2})?|\.\d{1,2})$/;
  if ((low && !decimal.test(low)) || (high && !decimal.test(high))) return 'Enter a price using up to two decimal places.';
  return low && high && Number(low) > Number(high) ? 'Minimum price must be less than or equal to maximum price.' : '';
}

function styles(c: DesignColors) {
  return StyleSheet.create({
    stack: { gap: 8 }, bar: { flexDirection: 'row', gap: 6, alignItems: 'center' },
    nativeSearchRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 18, marginTop: 5, marginBottom: 7 },
    searchField: { flex: 1, minWidth: 0 }, cancelSearch: { justifyContent: 'center', minHeight: 44, paddingHorizontal: 4 },
    cancelLabel: { fontSize: 14, fontWeight: '700', color: c.brandInk },
    searchPage: { paddingHorizontal: 16, paddingTop: 12, gap: 5 },
    searchPageTitle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    searchResultLine: { minHeight: 51, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth },
    categoryLine: { minHeight: 44, borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8 },
    categoryLabel: { flex: 1, color: c.textStrong, fontSize: 14, fontWeight: '600' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    result: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'space-between', paddingTop: native ? 7 : 0 },
    copy: { flex: 1, minWidth: 0, gap: 2 }, heading: { color: c.textStrong, fontSize: native ? 31 : 20, fontWeight: '800', letterSpacing: native ? -1.15 : -0.5 },
    label: { color: c.textPrimary, fontSize: 15, fontWeight: '700', paddingTop: 6 }, caption: { color: c.textSecondary, fontSize: 13, lineHeight: 18 },
    suggestions: { backgroundColor: c.surface, borderRadius: 9 }, suggestion: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 43, paddingHorizontal: 9 },
    hintName: { flex: 1, color: c.textPrimary, fontSize: 14 }, error: { color: c.danger, fontSize: 14, lineHeight: 21 },
    compare: { backgroundColor: c.surfaceMuted, borderColor: c.border, borderWidth: native ? 0 : StyleSheet.hairlineWidth, padding: 8, borderRadius: 12,
      flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    catalogBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4,
      borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 3 },
    toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    toolbarButton: { minHeight: 44, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12 },
    toolbarActive: { backgroundColor: c.brandSoft, paddingHorizontal: 8 },
    toolbarActiveLabel: { color: c.brandInk },
    toolbarLabel: { fontSize: 13, fontWeight: '700', color: c.textPrimary },
    sortOption: { minHeight: 50, borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    sortLabel: { color: c.textStrong, fontSize: 15, fontWeight: '600' },
    specificationDisclosure: { minHeight: 44, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    filterBody: { gap: 7, paddingTop: 6, paddingBottom: 16 }, number: { minWidth: 102, flex: 1 },
    input: { minHeight: 44, borderRadius: 9, paddingHorizontal: 11, fontSize: 16, color: c.textStrong, backgroundColor: c.surfaceMuted },
  });
}
