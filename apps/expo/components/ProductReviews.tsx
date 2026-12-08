import { Icon as UiIcon } from './design/Icon';
import { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import type { ArchivedReview, ReviewPage, ReviewSort } from '../services/api/client';
import { usePickMate } from '../store/PickMateStore';
import { radius, useDesign } from '../theme';
import { MotionPressable } from './design/Motion';
import { Skeleton } from './workspace/Workspace';

const filters = [null, 5, 4, 3, 2, 1];
const native = Platform.OS !== 'web';
const sorts: { key: ReviewSort; label: string }[] = [
  { key: 'newest', label: 'Newest' },
  { key: 'oldest', label: 'Oldest' },
  { key: 'helpful', label: 'Most helpful' },
];

export function ProductReviews({ productId }: { productId: string }) {
  const { agentApi } = usePickMate();
  const { colors } = useDesign();
  const [filter, setFilter] = useState<number | null>(null);
  const [sort, setSort] = useState<ReviewSort>('newest');
  const [offset, setOffset] = useState(0);
  const [metadata, setMetadata] = useState<ReviewPage>();
  const [page, setPage] = useState<ReviewPage>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(!native);
  const [openEvidence, setOpenEvidence] = useState<string>();

  useEffect(() => {
    let active = true;
    void agentApi.productReviews(productId, filter, sort, offset).then((result) => {
      if (!active) return;
      setMetadata(result);
      setPage(result);
    }).catch(() => {
      if (active) setError(true);
    });
    return () => { active = false; };
  }, [agentApi, productId, filter, sort, offset, attempt]);

  function goTo(nextOffset: number) {
    if (offset === nextOffset) return;
    setPage(undefined);
    setError(false);
    setOffset(nextOffset);
  }

  function chip(label: string, selected: boolean, onPress: () => void) {
    return <MotionPressable key={label} accessibilityRole="button" accessibilityState={{ selected }}
      onPress={onPress} style={[styles.chip, { backgroundColor: selected ? colors.brandSoft : colors.surfaceMuted }]}>
      <Text style={[styles.chipLabel, { color: selected ? colors.brandInk : colors.textSecondary }]}>{label}</Text>
    </MotionPressable>;
  }

  const ratedCount = metadata ? Object.values(metadata.stars).reduce((total, count) => total + count, 0) : 0;
  const evidence = metadata?.evidence;

  return <View style={styles.content}>
    {metadata ? <>
      <View style={styles.stats}>
        <View style={styles.marketplace}>
          {metadata.average_rating != null && <View style={styles.ratingLine}>
            {native && <UiIcon name="star" size={16} color={colors.warning} />}
            <Text style={[styles.rating, { color: colors.textStrong }]}>
              {metadata.average_rating.toFixed(1)}<Text style={[styles.meta, { color: colors.textSecondary }]}> / 5</Text>
            </Text>
          </View>}
          <Text style={[styles.meta, { color: colors.textSecondary }]}>{metadata.rating_count.toLocaleString('en-US')}<Text style={native ? styles.mobileBreak : undefined}>{native ? '\n' : ' '}marketplace ratings</Text></Text>
        </View>
        {native && ratedCount > 0 && <View style={styles.distribution} accessibilityLabel={`Rating distribution from ${ratedCount} archived reviews`}>
          {[5, 4, 3, 2, 1].map((stars) => {
            const count = metadata.stars[stars] ?? 0;
            return <View key={stars} style={styles.barRow} accessible accessibilityLabel={`${stars} stars, ${count} archived reviews`}>
              <Text style={[styles.barLabel, { color: colors.textSecondary }]}>{stars}</Text>
              <View style={[styles.bar, { backgroundColor: colors.surfaceMuted }]}>
                <View style={[styles.barFill, { width: `${100 * count / ratedCount}%`, backgroundColor: colors.brand }]} />
              </View>
              <Text style={[styles.barCount, { color: colors.textSecondary }]}>{count}</Text>
            </View>;
          })}
          <Text style={[styles.distributionSource, { color: colors.textSecondary }]}>{ratedCount.toLocaleString('en-US')} archived reviews with ratings</Text>
        </View>}
        {!native && <View style={styles.marketplace}>
          <Text style={[styles.rating, { color: colors.textStrong }]}>{metadata.archived_count.toLocaleString('en-US')}</Text>
          <Text style={[styles.meta, { color: colors.textSecondary }]}>Archived customer reviews</Text>
        </View>}
      </View>
      {native && evidence && (evidence.positive.length || evidence.critical.length) > 0 && <View style={[styles.evidence, { backgroundColor: colors.surfaceWarm }]}>
        <Text accessibilityRole="header" style={[styles.evidenceHeading, { color: colors.textStrong }]}>What customers say</Text>
        {([
          { title: 'Praised', icon: 'add-circle-outline', items: evidence.positive },
          { title: 'Criticized', icon: 'remove-circle-outline', items: evidence.critical },
        ] as const).map(({ title, icon, items }) => items.length ? <View style={styles.evidenceGroup} key={title}>
          <View style={styles.evidenceLabelRow}>
            <UiIcon name={icon} size={17} color={colors.brandInk} />
            <Text style={[styles.evidenceLabel, { color: colors.textStrong }]}>{title}</Text>
          </View>
          {items.map((item) => <MotionPressable key={item.id} accessibilityRole='button' accessibilityState={{ expanded: openEvidence === item.id }}
            accessibilityLabel={`Read ${item.rating ?? ''}-star review: ${item.title ?? 'Customer review'}`}
            onPress={() => setOpenEvidence((old) => old === item.id ? undefined : item.id)} style={styles.evidenceQuoteRow}>
            <View style={styles.evidenceQuoteCopy}>
              {!!item.title && <Text numberOfLines={openEvidence === item.id ? undefined : 1} style={[styles.evidenceTitle, { color: colors.textStrong }]}>{item.title}</Text>}
              <Text numberOfLines={openEvidence === item.id ? undefined : 2} style={[styles.evidenceQuote, { color: colors.textSecondary }]}>{item.text}</Text>
            </View>
            <UiIcon name={openEvidence === item.id ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} />
          </MotionPressable>)}
        </View> : null)}
      </View>}
      {expanded && metadata.archived_count > 0 && <>
        <View style={styles.filters} accessibilityLabel="Filter archived reviews by rating">
          {filters.map((value) => chip(
            value === null ? 'All stars' : `${value} ★ (${metadata.stars[value]})`,
            filter === value,
            () => {
              if (filter === value) return;
              setPage(undefined);
              setError(false);
              setFilter(value);
              setOffset(0);
            },
          ))}
        </View>
        <View style={styles.filters} accessibilityLabel="Sort archived reviews">
          {sorts.map(({ key, label }) => chip(label, sort === key, () => {
            if (sort === key) return;
            setPage(undefined);
            setError(false);
            setSort(key);
            setOffset(0);
          }))}
        </View>
      </>}
    </> : null}
    {error ? <View style={styles.filters}>
      <Text accessibilityRole="alert" style={[styles.meta, { color: colors.danger }]}>Reviews could not load.</Text>
      {chip('Try again', false, () => { setError(false); setAttempt((value) => value + 1); })}
    </View> : !page ? <Skeleton label="Loading archived reviews" /> : <>
      {!page.items.length && <Text style={[styles.meta, { color: colors.textSecondary }]}>
        {filter ? `No archived reviews with ${filter} ${filter === 1 ? 'star' : 'stars'}.` : 'No archived review text is available.'}
      </Text>}
      {expanded && page.total > page.limit && <View style={styles.pagination}>
        <Text accessibilityLiveRegion="polite" style={[styles.meta, { color: colors.textSecondary }]}>
          {page.offset + 1}–{page.offset + page.items.length} of {page.total} reviews
        </Text>
        <View style={styles.filters}>
          {offset > 0 && chip('Previous reviews', false, () => goTo(Math.max(0, offset - page.limit)))}
          {offset + page.limit < page.total && chip('Next reviews', false, () => goTo(offset + page.limit))}
        </View>
      </View>}
      {(expanded ? page.items : page.items.slice(0, 2)).map((item) => <ReviewCard key={item.id} item={item} preview={!expanded} />)}
    </>}
    {native && Boolean(metadata?.archived_count) && <MotionPressable accessibilityRole="button" accessibilityState={{ expanded }}
      onPress={() => {
        if (expanded && (offset || filter !== null || sort !== 'newest')) {
          setPage(undefined);
          setError(false);
          setOffset(0);
          setFilter(null);
          setSort('newest');
        }
        setExpanded((current) => !current);
      }} style={styles.reviewToggle}>
      <Text style={[styles.toggleLabel, { color: colors.brandInk }]}>
        {expanded ? 'Fewer reviews' : `Browse ${metadata?.archived_count.toLocaleString('en-US')} archived reviews`}
      </Text>
      <UiIcon name={expanded ? 'chevron-up' : 'chevron-forward'} size={16} color={colors.brandInk} />
    </MotionPressable>}
  </View>;
}

function ReviewCard({ item, preview }: { item: ArchivedReview; preview: boolean }) {
  const { colors } = useDesign();
  const date = item.created_at ? new Date(item.created_at) : undefined;
  const formattedDate = date && Number.isFinite(date.getTime())
    ? date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    : null;
  return <View style={[styles.review, { borderTopColor: colors.border }]}>
    <View style={styles.filters}>
      {item.rating !== null && <Text style={[styles.chipLabel, { color: colors.brandInk }]}>★ {item.rating} / 5</Text>}
      {item.verified_purchase && <Text style={[styles.meta, { color: colors.success }]}>Verified purchase</Text>}
      {formattedDate && <Text style={[styles.meta, { color: colors.textSecondary }]}>{formattedDate}</Text>}
    </View>
    {item.title ? <Text style={[styles.reviewTitle, { color: colors.textStrong }]}>{item.title}</Text> : null}
    {item.text ? <Text numberOfLines={preview ? 3 : undefined} style={[styles.reviewText, { color: colors.textPrimary }]}>{item.text}</Text> : null}
    {item.helpful_count > 0 ? <Text style={[styles.meta, { color: colors.textSecondary }]}>
      {item.helpful_count.toLocaleString('en-US')} found this helpful
    </Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  content: { gap: 12 },
  stats: { gap: native ? 15 : 24, flexDirection: 'row', flexWrap: 'wrap' },
  marketplace: { minWidth: native ? 104 : 125, gap: 2 },
  rating: { fontSize: native ? 31 : 22, lineHeight: native ? 37 : 27, fontWeight: '800', fontVariant: ['tabular-nums'] },
  ratingLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mobileBreak: { fontSize: 12 },
  distribution: { flex: 1, minWidth: 150, gap: 4 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  barLabel: { width: 10, fontSize: 11, fontWeight: '600' },
  barCount: { minWidth: 25, fontSize: 10, textAlign: 'right', fontVariant: ['tabular-nums'] },
  bar: { flex: 1, height: 5, borderRadius: 3, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 3 },
  distributionSource: { fontSize: 10, lineHeight: 14, marginTop: 2, textAlign: 'right' },
  evidence: { borderRadius: 16, padding: 13, gap: 10 },
  evidenceHeading: { fontSize: 17, fontWeight: '800', letterSpacing: -0.25 },
  evidenceGroup: { gap: 2 },
  evidenceLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  evidenceLabel: { fontSize: 13, fontWeight: '700' },
  evidenceQuoteRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingLeft: 22, paddingVertical: 5, minHeight: 44 },
  evidenceQuoteCopy: { flex: 1, minWidth: 0, gap: 2 },
  evidenceTitle: { fontSize: 13, lineHeight: 16, fontWeight: '600' },
  evidenceQuote: { fontSize: 13, lineHeight: 18 },
  meta: { fontSize: 13, lineHeight: 19 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7 },
  chip: { minHeight: 38, borderRadius: radius.sm, paddingHorizontal: 10, justifyContent: 'center' },
  chipLabel: { fontSize: 13, fontWeight: '700' },
  pagination: { flexDirection: 'row', gap: 8, justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' },
  review: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 12, gap: 6 },
  reviewTitle: { fontSize: 15, fontWeight: '700', lineHeight: 21 },
  reviewText: { fontSize: 14, lineHeight: 21 },
  reviewToggle: { alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  toggleLabel: { fontSize: 14, fontWeight: '700' },
});
