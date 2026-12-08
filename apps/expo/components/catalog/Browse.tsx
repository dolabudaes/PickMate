import { Icon as UiIcon, type IconName } from '../design/Icon';
import { Portal } from '@gorhom/portal';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, BackHandler, FlatList, InteractionManager, Keyboard, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Reanimated, { ReduceMotion, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { displayTitle } from '../../lib/format';
import type { CatalogSearch, PickMateApiClient } from '../../services/api/client';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign, type DesignColors } from '../../theme';
import type { Product } from '../../types';
import { MotionPressable, Reveal, acknowledgeAction, motion, useMotionLayout } from '../design/Motion';
import { ProductCard } from '../ProductCard';
import { useResponsiveLayout } from '../responsive';
import { Action, EmptyState, messageFor } from '../workspace/Workspace';

export type CatalogPath = { value: string; label: string; count: number; path: string[] };
type CatalogMeta = Awaited<ReturnType<PickMateApiClient['catalog']>> & { taxonomy?: CatalogPath[] };
const catalogReads = new WeakMap<PickMateApiClient, Promise<CatalogMeta>>();
const limit = 24;
const native = Platform.OS !== 'web';

export function useCatalogMeta() {
  const { agentApi } = usePickMate();
  const [data, setData] = useState<CatalogMeta>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    let result = catalogReads.get(agentApi);
    if (!result) {
      result = agentApi.catalog();
      catalogReads.set(agentApi, result);
      void result.catch(() => catalogReads.delete(agentApi));
    }
    void result.then((value) => { if (current) { setData(value); setError(''); } }, (failure: unknown) => {
      if (current) setError(messageFor(failure));
    });
    return () => { current = false; };
  }, [agentApi, retry]);
  return { meta: data, metaError: error, retryMeta: () => setRetry((n) => n + 1) };
}

export function usePagedProducts(params: CatalogSearch) {
  const { searchCatalog } = usePickMate();
  const reflow = useMotionLayout();
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([params, retry]);
  const active = useRef(key);
  active.current = key;
  const generation = useRef(0);
  const pending = useRef<number>();
  const seen = useRef(new Set<string>());
  const [state, setState] = useState<{ key: string; items: Product[]; total: number; offset: number; more: boolean }>();
  const [dialog, setDialog] = useState({ firstError: '', pageError: '', loadingMore: false });
  const page = state?.key === key ? state : undefined;

  useEffect(() => {
    let mounted = true;
    generation.current += 1;
    setDialog({ firstError: '', pageError: '', loadingMore: false });
    void searchCatalog({ ...params, limit, offset: 0 }).then((result) => {
      if (!mounted || active.current !== key) return;
      if (seen.current.size) reflow();
      seen.current = new Set(result.items.map((item) => item.id));
      setState({ key, items: result.items, total: result.total ?? result.count,
        offset: result.count, more: result.total === undefined ? result.count === limit : result.count < result.total });
    }).catch((failure: unknown) => {
      if (mounted && active.current === key) setDialog({ firstError: messageFor(failure), pageError: '', loadingMore: false });
    });
    return () => { mounted = false; generation.current += 1; };
  }, [key, params, reflow, searchCatalog]);

  const loadMore = useCallback(async () => {
    const version = generation.current;
    if (!page?.more || pending.current === version) return;
    pending.current = version;
    const isCurrent = () => active.current === key && generation.current === version;
    setDialog({ firstError: '', pageError: '', loadingMore: true });
    try {
      const result = await searchCatalog({ ...params, limit, offset: page.offset });
      if (!isCurrent()) return;
      const nextOffset = page.offset + result.count;
      const additions = result.items.filter((item) => !seen.current.has(item.id));
      additions.forEach((item) => seen.current.add(item.id));
      setState({ key, items: [...page.items, ...additions], total: result.total ?? page.total, offset: nextOffset,
        more: result.count > 0 && (result.total === undefined ? result.count === limit : nextOffset < result.total) });
    } catch (failure) {
      if (isCurrent()) setDialog({ firstError: '', pageError: messageFor(failure), loadingMore: false });
    } finally {
      if (pending.current === version) pending.current = undefined;
      if (isCurrent()) setDialog((state) => ({ ...state, loadingMore: false }));
    }
  }, [key, page, params, searchCatalog]);
  return { page, ...dialog, loadMore, retry: () => setRetry((n) => n + 1) };
}

export function useShopCards(compare = false) {
  const { cart, savedPicks, compareIds, toggleCompare, addToCart, removeSavedPick, saveProductToWishlist } = usePickMate();
  const [warning, setWarning] = useState('');
  const pending = useRef(new Set<string>());
  async function execute(key: string, action: () => Promise<void>) {
    if (pending.current.has(key)) return;
    pending.current.add(key);
    setWarning('');
    try { await action(); }
    catch (failure) { setWarning(messageFor(failure)); }
    finally { pending.current.delete(key); }
  }
  function render(product: Product) {
    const saved = savedPicks.some((item) => item.productId === product.id);
    const inCart = cart.some((item) => item.productId === product.id);
    const compared = compareIds.includes(product.id);
    return <ProductCard product={product} saved={saved} inCart={inCart} compared={compared}
      onOpen={() => router.push({ pathname: '/product/[id]', params: { id: product.id } })}
      onSave={() => void execute(`save:${product.id}`, async () => {
        await (saved ? removeSavedPick(product.id) : saveProductToWishlist(product.id));
        if (!saved) acknowledgeAction();
      })}
      onAdd={() => { if (inCart) router.push('/cart'); else void execute(`cart:${product.id}`, () => addToCart(product.id, { sourceType: 'product' })); }}
      onCompare={compare ? () => {
        if (!compared && compareIds.length >= 4) setWarning('Select up to four products to compare.');
        else { setWarning(''); toggleCompare(product.id); }
      } : undefined} />;
  }
  return { render, warning };
}

export function ProductGrid({ list, header, render, emptyText = 'No matching products' }: {
  list: ReturnType<typeof usePagedProducts>; header: ReactNode; render: (product: Product) => ReactNode; emptyText?: string;
}) {
  const { colors, reduceMotion } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const { width } = useResponsiveLayout();
  const columns = width >= 1160 ? 5 : width >= 790 ? 4 : width >= 550 ? 3 : 2;
  const initial = !list.page && !list.firstError;
  const items = list.page?.items ?? [];
  const hasMore = Boolean(list.page?.more);
  return <FlatList key={columns} data={items} numColumns={columns} keyExtractor={(product) => product.id}
    keyboardShouldPersistTaps='handled' showsVerticalScrollIndicator={false}
    initialNumToRender={columns * 3} maxToRenderPerBatch={columns * 3} windowSize={6}
    contentContainerStyle={s.list} columnWrapperStyle={s.gridRow}
    ListHeaderComponent={<View style={s.listHeader}>{header}</View>}
    renderItem={({ item, index }) => <View style={[s.cell, { width: `${100 / columns}%` }]}>
      {!reduceMotion && index < columns ? <Reveal style={native && s.revealCell}>{render(item)}</Reveal> : render(item)}
    </View>}
    onEndReachedThreshold={0.45} onEndReached={hasMore && !list.pageError ? list.loadMore : undefined}
    ListEmptyComponent={initial ? <View accessibilityLabel='Loading products' style={[s.gridRow, s.skeletonRow]}>
      {Array.from({ length: columns }, (_, index) => <View key={index} style={[s.cell, { width: `${100 / columns}%` }]}>
        <View style={s.skeleton} /><View style={s.skeletonLine} />
      </View>)}
    </View> : list.firstError ? <View style={s.empty}><Text accessibilityRole='alert' style={s.error}>{list.firstError}</Text>
      <Action label='Retry catalog' onPress={list.retry} /></View> : <View style={s.empty}><EmptyState title={emptyText} /></View>}
    ListFooterComponent={hasMore ? <View style={s.footer}>
      {list.pageError ? <Text accessibilityRole='alert' style={s.error}>{list.pageError}</Text> : null}
      <Action label={list.loadingMore ? 'Loading products…' : list.pageError ? 'Retry loading products' : 'Load more products'}
        disabled={list.loadingMore} onPress={() => void list.loadMore()} />
    </View> : null} />;
}

export function SearchBar({ value, onChange, onSearch, onFocus, autoFocus = false, history = [] }: {
  value: string; onChange: (value: string) => void; onSearch: (value: string) => void; onFocus?: () => void; autoFocus?: boolean; history?: string[];
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const [focused, setFocused] = useState(false);
  const input = useRef<TextInput>(null);
  useEffect(() => {
    if (!autoFocus) return;
    const focus = InteractionManager.runAfterInteractions(() => input.current?.focus());
    return () => focus.cancel();
  }, [autoFocus]);
  return <View style={s.searchWrap}>
    <View style={[s.search, native && s.nativeSearch, native && focused && { borderColor: colors.brand }]}>
      <UiIcon name='search-outline' size={19} color={colors.textSecondary} />
      <TextInput ref={input} accessibilityLabel='Search products' placeholder={native ? 'Search products' : 'Search products or brands'} placeholderTextColor={colors.textSoft}
        value={value} onChangeText={onChange} onFocus={() => { setFocused(true); onFocus?.(); }} onBlur={() => setFocused(false)} onSubmitEditing={() => onSearch(value)}
        style={s.searchInput} maxLength={160} returnKeyType='search' />
      {value ? <Pressable accessibilityRole='button' accessibilityLabel='Clear search' style={s.smallIcon} onPress={() => onChange('')}>
        <UiIcon name='close-circle' size={17} color={colors.textSoft} />
      </Pressable> : null}
      {(!native || Boolean(value.trim())) && <MotionPressable accessibilityRole='button' accessibilityLabel='Search catalog' style={[s.primary, native && s.nativeSearchButton]} onPress={() => onSearch(value)}>
        <Text style={[s.primaryText, native && { color: colors.brandInk }]}>Search</Text>
      </MotionPressable>}
    </View>
    {!value && history.length > 0 && (!native || focused) && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps='handled' contentContainerStyle={s.rail}>
      {history.slice(0, 3).map((query) => <BrowseChip key={query} label={query} onPress={() => onSearch(query)} />)}
    </ScrollView>}
  </View>;
}

export function useSearchHistory() {
  const { agentApi } = usePickMate();
  const [entries, setEntries] = useState<string[]>([]);
  const queue = useRef(Promise.resolve());
  const activeApi = useRef(agentApi);
  activeApi.current = agentApi;
  const update = useCallback((next?: (current: string[]) => string[]) => {
    queue.current = queue.current.then(async () => {
      const session = await agentApi.sessionId();
      const key = `pickmate.catalog.history.v1.${session}`;
      const raw = await AsyncStorage.getItem(key);
      let value: unknown = [];
      try { if (raw) value = JSON.parse(raw); } catch { /* A new search replaces malformed history. */ }
      const previous = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
      const history = next ? next(previous) : previous;
      if (activeApi.current === agentApi) setEntries(history);
      if (next) await AsyncStorage.setItem(key, JSON.stringify(history));
    }).catch(() => undefined);
  }, [agentApi]);
  useFocusEffect(useCallback(() => { update(); }, [update]));
  const remember = useCallback((query: string) => {
    update((previous) => [query, ...previous.filter((item) => item.toLowerCase() !== query.toLowerCase())].slice(0, 6));
  }, [update]);
  return { entries, remember, clear: () => update(() => []) };
}

export function useSearchSuggestions(value: string, enabled: boolean) {
  const { agentApi } = usePickMate();
  const [result, setResult] = useState<{ key: string; names: string[] }>();
  const query = value.trim();
  useEffect(() => {
    if (!enabled || query.length < 2) return;
    let active = true;
    const timer = setTimeout(() => {
      void agentApi.products({ q: query, limit: 5 }).then((payload) => {
        if (active) setResult({ key: query, names: [...new Set(payload.items.map(displayTitle))] });
      }).catch(() => undefined);
    }, 280);
    return () => { active = false; clearTimeout(timer); };
  }, [agentApi, enabled, query]);
  return enabled && result?.key === query ? result.names : [];
}

export function CategoryRail({ paths, selected, onSelect, onAll }: { paths: CatalogPath[]; selected?: string; onSelect: (value: string) => void; onAll: () => void }) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const sorted = useMemo(() => {
    const ordered = [...paths].filter((entry) => entry.path.length > 0).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return native ? ordered.filter((entry, index) => ordered.findIndex((item) => item.label === entry.label) === index) : ordered;
  }, [paths]);
  const visible = sorted.slice(0, 6);
  const active = paths.find((entry) => entry.value === selected);
  if (active && !visible.some((entry) => entry.value === active.value)) visible.unshift(active);
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail} accessibilityLabel='Catalog categories'>
    <BrowseChip label='All categories' onPress={onAll} icon='grid-outline' />
    {visible.map((entry) => <BrowseChip key={entry.value} active={entry.value === selected} label={entry.label}
      accessibilityLabel={`Browse ${entry.label}, ${entry.count} products`} onPress={() => onSelect(entry.value)} />)}
  </ScrollView>;
}

export function BrowseChip({ label, active, onPress, accessibilityLabel, icon }: {
  label: string; active?: boolean; onPress: () => void; accessibilityLabel?: string; icon?: IconName;
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  return <MotionPressable accessibilityRole='button' accessibilityLabel={accessibilityLabel || label} accessibilityState={{ selected: Boolean(active) }}
    onPress={onPress} style={[s.chip, native && s.nativeChip, active && s.chipActive, native && active && s.nativeChipActive]}>
    {icon && <UiIcon name={icon} size={15} color={active ? colors.brandInk : colors.textSecondary} />}
    <Text numberOfLines={1} style={active ? s.activeText : s.chipText}>{label}</Text>
  </MotionPressable>;
}

export function BrowseSheet({ title, visible, onClose, onDismiss, children, footer, compact = false, contentHeight }: {
  title: string; visible: boolean; onClose: () => void; onDismiss?: () => void; children: ReactNode; footer?: ReactNode; compact?: boolean; contentHeight?: number;
}) {
  const { colors, reduceMotion } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const { isDesktop } = useResponsiveLayout();
  const insets = useSafeAreaInsets();
  const delta = useRef(new Animated.Value(0)).current;
  const nativeY = useSharedValue(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const finishClose = useCallback(() => closeRef.current(), []);
  useEffect(() => {
    if (native) {
      nativeY.value = !visible || reduceMotion || isDesktop ? 0 : 65;
      if (visible && !reduceMotion && !isDesktop) nativeY.value = withSpring(0, { ...motion.spring, reduceMotion: ReduceMotion.System });
      return;
    }
    delta.setValue(!visible || reduceMotion || isDesktop ? 0 : 46);
    if (visible && !reduceMotion && !isDesktop) {
      const animator = Animated.spring(delta, { toValue: 0, useNativeDriver: Platform.OS !== 'web', ...motion.spring });
      animator.start();
      return () => animator.stop();
    }
  }, [delta, isDesktop, nativeY, reduceMotion, visible]);
  const pan = useMemo(() => Gesture.Pan().activeOffsetY(7).failOffsetX([-18, 18])
    .onUpdate(({ translationY }) => { if (!reduceMotion) nativeY.value = Math.max(0, translationY); })
    .onEnd(({ translationY, velocityY }) => {
      if (translationY > 78 || (translationY > 24 && velocityY > 850)) {
        if (reduceMotion) runOnJS(finishClose)();
        else nativeY.value = withTiming(460, { duration: 155, reduceMotion: ReduceMotion.System }, (finished) => {
          if (finished) runOnJS(finishClose)();
        });
      } else nativeY.value = withSpring(0, { ...motion.spring, reduceMotion: ReduceMotion.System });
    }), [finishClose, nativeY, reduceMotion]);
  const nativeSlide = useAnimatedStyle(() => ({ transform: [{ translateY: nativeY.value }] }));
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 8 && g.dy > Math.abs(g.dx),
    onPanResponderMove: (_, g) => { if (!reduceMotion) delta.setValue(Math.max(0, g.dy)); },
    onPanResponderRelease: (_, g) => {
      if (g.dy > 72) closeRef.current();
      else Animated.spring(delta, { toValue: 0, useNativeDriver: Platform.OS !== 'web', ...motion.spring }).start();
    },
    onPanResponderTerminate: () => delta.setValue(0),
  }), [delta, reduceMotion]);
  useEffect(() => {
    if (Platform.OS !== 'android' || !visible) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { closeRef.current(); return true; });
    return () => back.remove();
  }, [visible]);
  const bottomPadding = Math.max(insets.bottom, 12);
  const compactHeight = contentHeight ? { height: contentHeight + bottomPadding, maxHeight: '78%' as const } : compact && { height: '66%' as const };
  const sheetStyle = [s.sheet, !isDesktop && compactHeight, isDesktop && s.dialog, { paddingBottom: bottomPadding }];
  const panel = <>
        {!isDesktop && (native ? <GestureDetector gesture={pan}><View collapsable={false} style={s.gripTouch}><View style={s.grip} /></View></GestureDetector>
          : <View {...drag.panHandlers} style={s.gripTouch}><View style={s.grip} /></View>)}
        <View style={s.sheetTitle}>
          <Text accessibilityRole='header' style={s.heading}>{title}</Text>
          <Pressable accessibilityRole='button' accessibilityLabel={`Close ${title.toLowerCase()}`} onPress={onClose} style={s.smallIcon}>
            <UiIcon name='close' size={22} color={colors.textStrong} />
          </Pressable>
        </View>
        <View style={s.sheetBody}>{children}</View>
        {footer ? <View style={s.sheetFooter}>{footer}</View> : null}
  </>;
  const content = (
    <View style={[s.scrim, isDesktop && s.scrimDesktop, Platform.OS === 'android' && s.androidOverlay]}>
      <Pressable accessible={false} style={StyleSheet.absoluteFillObject} onPress={onClose} />
      {native ? <Reanimated.View accessibilityViewIsModal style={[...sheetStyle, nativeSlide]}>{panel}</Reanimated.View>
        : <Animated.View accessibilityViewIsModal style={[...sheetStyle, { transform: [{ translateY: delta }] }]}>{panel}</Animated.View>}
    </View>
  );
  // Android's Fabric dialog can report an empty content frame. Use the app's
  // measured root so the sheet has correct layout, touch and focus bounds.
  if (Platform.OS === 'android') return visible ? <Portal hostName='android-browse-sheets'>{content}</Portal> : null;
  return <Modal visible={visible} transparent animationType={reduceMotion ? 'none' : 'fade'} onRequestClose={onClose} onDismiss={onDismiss}>
    {native ? <GestureHandlerRootView style={s.modalRoot}>{content}</GestureHandlerRootView> : content}
  </Modal>;
}

export function CategoryPicker({ visible, entries, selected, failure, onRetry, onClose, onSelect }: {
  visible: boolean; entries: CatalogPath[]; selected: string; failure?: string; onRetry?: () => void; onClose: () => void; onSelect: (value: string) => void;
}) {
  const { colors } = useDesign();
  const s = useMemo(() => styles(colors), [colors]);
  const [query, setQuery] = useState('');
  const available = useMemo(() => [...entries].sort((a, b) => a.path.join(' ').localeCompare(b.path.join(' ')))
    .filter((entry) => [entry.label, ...entry.path].join(' ').toLowerCase().includes(query.trim().toLowerCase())), [entries, query]);
  function choose(value: string) { Keyboard.dismiss(); onSelect(value); onClose(); setQuery(''); }
  return <BrowseSheet title='All categories' visible={visible} onClose={onClose}>
    <TextInput accessibilityLabel='Find a category' placeholder='Find a category' placeholderTextColor={colors.textSoft} value={query}
      onChangeText={setQuery} style={s.sheetInput} />
    {!query.trim() && <BrowseChip label='Browse all products' active={!selected} onPress={() => choose('')} />}
    <FlatList keyboardShouldPersistTaps='handled' data={available} keyExtractor={(entry) => entry.value} style={s.categoryResults}
      ListEmptyComponent={failure ? <View style={s.empty}><Text style={s.error}>{failure}</Text>{onRetry ? <Action label='Retry categories' onPress={onRetry} /> : null}</View>
        : <Text style={s.caption}>{entries.length ? 'No matching categories' : 'Loading categories…'}</Text>}
      renderItem={({ item }) => <MotionPressable accessibilityRole='button' accessibilityState={{ selected: item.value === selected }}
        accessibilityLabel={`${item.label}, ${item.count} products${item.path.length > 1 ? ', ' + item.path.slice(0, -1).join(' / ') : ''}`}
        onPress={() => choose(item.value)} style={s.categoryOption}>
        <View style={s.optionCopy}>
          <Text style={s.optionLabel}>{item.label}</Text>
          {item.path.length > 1 ? <Text numberOfLines={1} style={s.caption}>{item.path.slice(0, -1).join(' / ')}</Text> : null}
        </View>
        <Text style={s.caption}>{item.count}</Text>
      </MotionPressable>} />
  </BrowseSheet>;
}

const styles = (c: DesignColors) => StyleSheet.create({
  list: { width: '100%', maxWidth: 1352, alignSelf: 'center', paddingHorizontal: native ? 13 : 12, paddingBottom: 28 },
  listHeader: { paddingTop: native ? 5 : 12, paddingHorizontal: 5, paddingBottom: native ? 14 : 10 }, gridRow: { alignItems: 'stretch' },
  skeletonRow: { flexDirection: 'row' },
  cell: { paddingHorizontal: 5, paddingBottom: native ? 17 : 10, minWidth: 0 },
  revealCell: { flex: 1 },
  skeleton: { aspectRatio: native ? 1.04 : 1.23, borderRadius: native ? 19 : 9, backgroundColor: c.surfaceMuted },
  skeletonLine: { height: 13, borderRadius: 5, marginTop: 11, width: '73%', backgroundColor: c.surfaceMuted },
  empty: { padding: 14, gap: 9 }, footer: { alignItems: 'center', gap: 8, padding: 14 },
  error: { fontSize: 14, lineHeight: 20, color: c.danger },
  searchWrap: { gap: 4 }, search: { flexDirection: 'row', alignItems: 'center', borderRadius: 14, gap: 8, minHeight: 46,
    borderWidth: 1.5, borderColor: c.brand, paddingLeft: 11, paddingRight: 3, backgroundColor: c.surface },
  searchInput: { flex: 1, minWidth: 0, minHeight: 42, fontSize: 16, color: c.textStrong },
  nativeSearch: { borderWidth: 1, borderColor: c.surfaceMuted, borderRadius: 16, paddingLeft: 13, gap: 8, backgroundColor: c.surfaceMuted },
  primary: { backgroundColor: c.brand, borderRadius: 10, paddingHorizontal: 16, minHeight: 38, alignItems: 'center', justifyContent: 'center' },
  nativeSearchButton: { backgroundColor: 'transparent', paddingHorizontal: 10, minHeight: 44 },
  primaryText: { fontSize: 14, color: c.brandContrast, fontWeight: '700' },
  rail: { alignItems: 'center', gap: 7, paddingVertical: 2 },
  chip: { minHeight: 39, paddingHorizontal: 10, maxWidth: 224, flexDirection: 'row', alignItems: 'center', gap: 6,
    borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, borderRadius: 9, backgroundColor: c.surface },
  chipActive: { backgroundColor: c.brandSoft, borderColor: c.brand },
  nativeChip: { borderRadius: 999, borderWidth: 0, minHeight: 38, backgroundColor: c.surfaceMuted },
  nativeChipActive: { backgroundColor: c.brandSoft },
  chipText: { color: c.textPrimary, fontSize: 13, fontWeight: '600', flexShrink: 1 },
  activeText: { color: c.brandInk, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  smallIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  modalRoot: { flex: 1 },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: c.overlay },
  androidOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 3000, elevation: 3000 },
  scrimDesktop: { alignItems: 'center', justifyContent: 'center', padding: 18 },
  sheet: { width: '100%', height: '78%', borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: c.surface, paddingHorizontal: 17 },
  dialog: { maxWidth: 590, height: '75%', borderRadius: 16, paddingTop: 8 },
  gripTouch: { height: 22, justifyContent: 'center', alignItems: 'center' }, grip: { width: 35, height: 4, borderRadius: 2, backgroundColor: c.borderStrong },
  sheetTitle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 7 },
  heading: { color: c.textStrong, fontSize: 20, fontWeight: '700' }, sheetBody: { flex: 1, minHeight: 0, gap: 7 },
  sheetFooter: { paddingTop: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
  sheetInput: { minHeight: 44, borderRadius: 9, backgroundColor: c.surfaceMuted, fontSize: 16, color: c.textStrong, paddingHorizontal: 11 },
  categoryResults: { flex: 1, minHeight: 0 }, optionCopy: { flex: 1, minWidth: 0 },
  categoryOption: { minHeight: 48, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
  optionLabel: { fontSize: 15, fontWeight: '600', color: c.textStrong }, caption: { fontSize: 13, color: c.textSecondary, lineHeight: 19 },
});
