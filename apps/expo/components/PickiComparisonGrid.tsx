import { Icon as UiIcon } from './design/Icon';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { displayPrice, displayTitle, formatPrice } from '../lib/format';
import type { ComparisonDiff } from '../lib/shoppingTurn';
import { radius, useDesign } from '../theme';
import type { Product } from '../types';
import { MotionPressable } from './design/Motion';
import { ProductVisual } from './ProductVisual';

type ComparisonColumn = { productId?: string; title?: string; price?: number | null };

function catalogRows(products: (Product | undefined)[], comparisonRows: ComparisonDiff[]) {
  const provided = new Set(comparisonRows.map(({ label }) => label.trim().toLowerCase()));
  const additional = new Map<string, ComparisonDiff>();
  products.forEach((product, index) => {
    const { details, rawAttributes } = product?.sourceFields ?? {};
    Object.entries({ ...rawAttributes, ...details }).forEach(([label, raw]) => {
      const key = label.trim().toLowerCase();
      if (!key || provided.has(key) || !['string', 'number', 'boolean'].includes(typeof raw)) return;
      const value = String(raw).trim();
      if (!value) return;
      const row = additional.get(key) ?? { label, values: Array<string>(products.length).fill('') };
      row.values[index] = value;
      additional.set(key, row);
    });
  });
  return [...additional.values()];
}

export function PickiComparisonGrid({ columns, rows = [], winner, getProduct, onOpen, onSave, savedProductIds }: {
  columns: ComparisonColumn[];
  rows?: ComparisonDiff[];
  winner?: string | null;
  getProduct: (id: string) => Product | undefined;
  onOpen: (id: string) => void;
  onSave?: (id: string) => void;
  savedProductIds?: string[];
}) {
  const { colors } = useDesign();
  const [width, setWidth] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const columnWidth = Math.max(137, Math.min(208, (width - (columns.length - 1) * 8) / columns.length));
  const isDifferent = (row: ComparisonDiff) => new Set(row.values.map((value) => value.trim().toLowerCase())
    .filter((value) => value && value !== 'not listed' && value !== 'not provided')).size > 1;
  const keyRows = rows.filter((row) => row.label.toLowerCase() !== 'price');
  const highlights = [...keyRows.filter(isDifferent), ...keyRows.filter((row) => !isDifferent(row))].slice(0, 3);
  const remaining = [...rows.filter((row) => !highlights.includes(row)),
    ...catalogRows(columns.map((column) => column.productId ? getProduct(column.productId) : undefined), rows)];
  const visibleRows = showAll ? [...highlights, ...remaining] : highlights;
  const hasOverflow = width > 0 && columnWidth * columns.length + (columns.length - 1) * 8 > width;
  if (!columns.length) return null;
  return (
    <View style={styles.content} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {hasOverflow && <Text style={[styles.hint, { color: colors.textSecondary }]}>Swipe to compare all {columns.length} products</Text>}
      <ScrollView horizontal nestedScrollEnabled directionalLockEnabled keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator
        style={styles.viewport} accessibilityLabel="Compare products side by side">
        <View style={styles.table}>
          <View style={styles.row}>
            {columns.map(({ productId, title, price }, index) => {
              const product = productId ? getProduct(productId) : undefined;
              const isWinner = Boolean(productId && productId === winner);
              const name = product ? displayTitle(product) : title || 'Product';
              const cost = price != null ? formatPrice({ currency: product?.currency || 'USD', currentPrice: price })
                : product ? displayPrice(product) : 'Price unavailable';
              const saved = Boolean(productId && savedProductIds?.includes(productId));
              return (
                <View key={productId || index} style={[styles.column, { width: columnWidth, borderColor: isWinner ? colors.brand : colors.border,
                  backgroundColor: colors.surface }]}>
                  <MotionPressable
                    accessibilityRole={productId ? 'link' : undefined}
                    accessibilityLabel={[name, cost, isWinner && 'Picki’s choice'].filter(Boolean).join(', ')}
                    onPress={productId ? () => onOpen(productId) : undefined}
                    style={styles.productLink}
                  >
                    <View style={[styles.thumbnail, { backgroundColor: colors.surfaceMuted }]}
                      accessibilityElementsHidden importantForAccessibility='no-hide-descendants'>
                      {product ? <ProductVisual product={product} /> : <UiIcon name="image-outline" size={18} color={colors.textSoft} />}
                    </View>
                    <Text numberOfLines={2} style={[styles.name, { color: colors.textStrong }]}>{name}</Text>
                    <Text style={[styles.price, { color: colors.textStrong }]}>{cost}</Text>
                    {isWinner ? <Text style={[styles.label, { color: colors.brandInk }]}>Picki’s choice</Text> : null}
                  </MotionPressable>
                  {onSave && productId ? (
                    <MotionPressable
                      onPress={() => onSave(productId)}
                      accessibilityRole="button"
                      accessibilityLabel={saved ? `View saved ${name}` : `Save ${name}`}
                      accessibilityState={{ selected: saved }}
                      style={[styles.save, { backgroundColor: colors.surfaceRaised }]}
                    >
                      <UiIcon name={saved ? 'bookmark' : 'bookmark-outline'} size={17} color={saved ? colors.brandInk : colors.textSecondary} />
                    </MotionPressable>
                  ) : null}
                </View>
              );
            })}
          </View>
          {visibleRows.map((row, index) => {
            const difference = isDifferent(row);
            return <View key={`${row.label}-${index}`} style={[styles.fact, { borderColor: colors.border }]}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {row.label}{difference ? ' · Differs' : ''}
              </Text>
              <View style={styles.row}>
                {columns.map((column, columnIndex) => {
                  const value = row.values[columnIndex] || 'Not provided';
                  const productName = column.title || (column.productId ? getProduct(column.productId)?.name : null) || `Product ${columnIndex + 1}`;
                  return <Text key={column.productId || columnIndex} accessibilityLabel={`${productName}, ${row.label}, ${value}`}
                    style={[styles.value, { width: columnWidth, color: colors.textPrimary }, difference && { backgroundColor: colors.surfaceMuted, fontWeight: '700' }]}>
                    {value}
                  </Text>;
                })}
              </View>
            </View>;
          })}
        </View>
      </ScrollView>
      {remaining.length > 0 && <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: showAll }}
        style={styles.disclosure} onPress={() => setShowAll((current) => !current)}>
        <Text style={[styles.disclosureLabel, { color: colors.brandInk }]}>{showAll ? 'Show key specs' : 'Show all specs'}</Text>
        <UiIcon name={showAll ? 'chevron-up' : 'chevron-down'} size={15} color={colors.brandInk} />
      </MotionPressable>}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: 6 },
  hint: { fontSize: 12, lineHeight: 17 },
  viewport: { flexGrow: 0 },
  table: { gap: 9, paddingBottom: 7 },
  row: { flexDirection: 'row', gap: 8 },
  column: { padding: 8, borderRadius: radius.lg, borderWidth: 1 },
  productLink: { flex: 1, gap: 5 },
  thumbnail: { width: '100%', aspectRatio: 1.14, borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  name: { fontSize: 14, fontWeight: '700', lineHeight: 18 },
  price: { fontSize: 20, lineHeight: 25, fontWeight: '800', fontVariant: ['tabular-nums'] },
  save: { position: 'absolute', right: 7, top: 7, width: 44, height: 44, borderRadius: 13, justifyContent: 'center', alignItems: 'center' },
  fact: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 5 },
  label: { fontSize: 11, lineHeight: 15, fontWeight: '700' },
  value: { fontSize: 13, lineHeight: 18, paddingHorizontal: 7, paddingVertical: 5, borderRadius: 6 },
  disclosure: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  disclosureLabel: { fontSize: 14, lineHeight: 19, fontWeight: '700' },
});
