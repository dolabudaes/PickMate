import { Icon as UiIcon } from '../design/Icon';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { agentMoney, isWaitingForPrice, marketSourceIsSimulated, priceAdjustmentObservation, purchaseSourceLink, reminderRepeat, type AgentObservation, type AgentRun, type AgentTask, type AgentTaskPatch } from '../../lib/agentWorkspace';
import { observedPriceSeries } from '../../lib/observedTrend';
import { ownedProductAmount, ownedProductDate, ownedProductLink, ownedProductMinorAmount, type OwnedProduct } from '../../lib/ownedProducts';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { acknowledgeAction, MotionPressable, Reveal, useMotionLayout } from '../design/Motion';
import { Action, dateTime, LoadState, messageFor, Status, TaskThumbnail, taskDisplayName, taskKinds, useWorkspaceData, useWorkspaceStyles } from './Workspace';
import { Field, TaskEditor } from './TaskEditor';
import { PriceChart } from './PriceChart';
import { PriceWatch, WatchFooter } from './PriceWatch';
import { CartDealResult } from './CartDealResult';
import { ShoppingResultProduct, shoppingProductStyles } from './ShoppingResultProduct';

function SourceLink({ url, source }: { url?: string | null; source?: unknown }) {
  const w = useWorkspaceStyles();
  const { colors } = useDesign();
  const [error, setError] = useState('');
  const link = purchaseSourceLink(url, source);
  if (!link) return null;
  const host = new URL(link).hostname;
  return (
    <View style={{ alignItems: 'flex-start' }}>
      <MotionPressable
        accessibilityRole='link'
        accessibilityLabel={`Open source on ${host}`}
        onPress={() => void Linking.openURL(link).catch((failure) => setError(messageFor(failure)))}
        style={recordStyles.source}
      >
        <Text style={[w.caption, { color: colors.brandInk, textDecorationLine: 'underline' }]} numberOfLines={1}>{host}</Text>
        <UiIcon name='open-outline' size={14} color={colors.brandInk} />
      </MotionPressable>
      {error ? <Text accessibilityLiveRegion='polite' style={w.error}>{error}</Text> : null}
    </View>
  );
}

function DetailLine({ label, value }: { label: string; value: string }) {
  const w = useWorkspaceStyles();
  return (
    <View style={w.between}>
      <Text style={w.caption}>{label}</Text>
      <Text selectable style={[w.rowTitle, recordStyles.detailValue]}>{value}</Text>
    </View>
  );
}

function entries(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    : [];
}
function RunResult({ run }: { run: AgentRun }) {
  const w = useWorkspaceStyles();
  const { colors } = useDesign();
  const result = run.result;
  if (!result) return null;
  const changes = entries(result.material_changes);
  const liveChecks = entries(result.live_checks);
  const coverage = result.coverage as { configured?: string[]; responded?: string[]; unavailable?: string[] } | undefined;
  const comparison = entries(result.compared_offers);
  const conditional = entries(result.conditional_offers);
  const simulated = marketSourceIsSimulated(run.source) || marketSourceIsSimulated(result.source_type);
  const source = simulated ? 'simulated_market' : run.source;
  const hasReviewEvidence = typeof result.review_count === 'number' || entries(result.review_excerpts).length > 0;
  return (
    <View style={{ gap: 6 }}>
      {typeof result.best_merchant === 'string' && typeof result.total_minor === 'number' && (
        <Text style={w.body}>
          {result.best_merchant} · {agentMoney(result.total_minor, String(result.currency))} including shipping
        </Text>
      )}
      {typeof result.difference_minor === 'number' && (
        <Text style={w.body}>
          {agentMoney(result.difference_minor, String(result.currency))} below your recorded purchase price
        </Text>
      )}
      {coverage && (
        <View style={{ gap: 3 }}>
          <Text style={w.caption}>
            {coverage.responded?.length || 0} of {coverage.configured?.length || 0} configured offer sources responded
          </Text>
          {coverage.responded?.length ? <Text style={w.caption}>Responded · {coverage.responded.join(', ')}</Text> : null}
          {coverage.unavailable?.length
            ? <Text style={w.caption}>Unavailable · {coverage.unavailable.join(', ')}</Text>
            : null}
        </View>
      )}
      {[...comparison, ...conditional].map((quote, index) => (
        <View key={`${String(quote.merchant)}:${index}`} style={{ gap: 3 }}>
          <DetailLine
            label={`${String(quote.merchant)}${index >= comparison.length ? ' · Conditional' : ''}`}
            value={agentMoney(Number(quote.total_minor), String(quote.currency))}
          />
          <Text style={w.caption}>
            {String(quote.variant)} · {String(quote.condition)} · {dateTime(String(quote.observed_at))}
          </Text>
          {typeof quote.shipping_minor === 'number' && <Text style={w.caption}>Shipping {agentMoney(quote.shipping_minor, String(quote.currency))}</Text>}
          {typeof quote.offer_terms === 'string' && <Text style={w.caption}>{quote.offer_terms}</Text>}
          <SourceLink url={typeof quote.source_url === 'string' ? quote.source_url : null} source={source} />
        </View>
      ))}
      {result.basis === 'user_schedule' && typeof result.scheduled_for === 'string' && (
        <Text style={w.caption}>Scheduled for {dateTime(result.scheduled_for)}</Text>
      )}
      {typeof result.catalog_updated_at === 'string' && (
        <Text style={w.caption}>Catalog updated {dateTime(result.catalog_updated_at)}</Text>
      )}
      {result.scope === 'same_category_path' && (
        <Text style={w.caption}>
          Installed catalog · same category path · compatibility requires checking
        </Text>
      )}
      {entries(result.products).map((item) => <View key={String(item.product_id)} style={{ gap: 3 }}>
        <Action label={`View ${String(item.product_id)}`} onPress={() => router.push(`/product/${String(item.product_id)}`)} />
        <Text style={w.caption}>{typeof item.total_minor === 'number'
          ? `${agentMoney(item.total_minor, String(item.currency))} · ${String(item.best_merchant)}`
          : String(item.message ?? item.status)}</Text>
      </View>)}
      {typeof result.match_count === 'number' && <Text style={w.caption}>
        {result.match_count} catalog matches · {String(result.new_match_count ?? 0)} new
      </Text>}
      {entries(result.matches).slice(0, 6).map((item) => <Action key={String(item.product_id)}
        label={String(item.title ?? item.product_id).slice(0, 96)} onPress={() => router.push(`/product/${String(item.product_id)}`)} />)}
      {typeof result.live_check_limit === 'number' && (
        <Text style={w.caption}>
          {liveChecks.filter((item) => item.status === 'verified').length} of {liveChecks.length} checked candidates had a verified live total
          {' '}· up to {result.live_check_limit} checked per run
        </Text>
      )}
      {Array.isArray(result.features) &&
        result.features.filter((f): f is string => typeof f === 'string').map((f, i) => (
          <Text key={i} style={w.body}>{f}</Text>
        ))}
      {entries(result.specifications).map((spec) => <DetailLine key={String(spec.key)} label={String(spec.key)} value={String(spec.value)} />)}
      {hasReviewEvidence && <ReviewFindings result={result} />}
      {entries(result.alternatives).map((item) => {
        const id = String(item.product_id);
        const live = liveChecks.find((check) => check.product_id === item.product_id);
        return (
          <View key={id} style={{ gap: 3 }}>
            <MotionPressable
              accessibilityRole='link'
              onPress={() => router.push({ pathname: '/product/[id]', params: { id } })}
            >
              <Text style={[w.body, { color: colors.brandInk }]}>
                {String(item.title)} · {agentMoney(Math.round(Number(item.reference_price) * 100), String(item.currency || 'USD'))}
                {' '}catalog price
              </Text>
            </MotionPressable>
            {changes.filter((change) => change.product_id === item.product_id).map((change) => (
              <Text key={String(change.change)} style={w.caption}>
                {change.change === 'new_candidate'
                  ? 'New to this watch'
                  : change.change === 'lower_verified_total' ? (simulated ? 'Lower simulated total' : 'Lower verified total') : 'Lower catalog price'}
              </Text>
            ))}
            {live?.status === 'verified' && typeof live.total_minor === 'number' && (
              <>
                <Text style={w.body}>
                  {String(live.merchant)} · {agentMoney(live.total_minor, String(live.currency))} including shipping
                </Text>
                <Text style={w.caption}>
                  {String(live.variant)} · {String(live.condition)} · {dateTime(String(live.observed_at))}
                </Text>
                <SourceLink url={typeof live.source_url === 'string' ? live.source_url : null} source={source} />
              </>
            )}
            {live?.status === 'no_matching_total' && <Text style={w.caption}>{simulated ? 'No comparable simulated total' : 'No comparable live total'}</Text>}
            {live?.status === 'unavailable' && <Text style={w.caption}>{simulated ? 'Simulation temporarily unavailable' : 'Live offer source unavailable'}</Text>}
            {live?.status === 'inconsistent_observation' && (
              <Text style={w.caption}>The source returned an older or inconsistent observation</Text>
            )}
          </View>
        );
      })}
      {entries(result.events).map((r, i) => <Text key={i} style={w.body}>{String(r.title)} · {String(r.message)}
      </Text>)}
      {!comparison.length && typeof result.source_url === 'string' && <SourceLink url={result.source_url} source={source} />}
    </View>
  );
}

function LatestFinding({ task, run }: { task: AgentTask; run?: AgentRun }) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const [matchLimit, setMatchLimit] = useState(6);
  const result = run?.result;
  if (!result) return null;
  if (task.kind === 'cart_deals') return <CartDealResult task={task} result={result.cart_plan} />;
  const simulated = task.quote_mode === 'simulated';
  const source = simulated ? 'simulated_market' : run?.source;
  if (task.kind === 'price_comparison') {
    const comparable = entries(result.compared_offers).filter((item) => typeof item.total_minor === 'number' && item.currency === task.currency)
      .sort((a, b) => Number(a.total_minor) - Number(b.total_minor));
    const conditional = entries(result.conditional_offers).filter((item) => typeof item.total_minor === 'number' && item.currency === task.currency);
    if (!comparable.length && !conditional.length) return <Text style={w.body}>No comparable prices yet.</Text>;
    const best = comparable[0]?.total_minor;
    return <View style={w.block}>
      <Text accessibilityRole='header' style={w.section}>{simulated ? 'Simulated Prices' : 'Available Prices'}</Text>
      {[...comparable, ...conditional].map((quote, index) => {
        const total = Number(quote.total_minor);
        const membership = index >= comparable.length;
        return <View key={`${String(quote.merchant)}-${index}`} style={[recordStyles.finding, {
          backgroundColor: colors.surfaceMuted,
        }]}>
          <View style={w.between}>
            <Text style={w.rowTitle}>{String(quote.merchant)}</Text>
            <Text style={[recordStyles.findingAmount, { color: index === 0 && !membership ? colors.success : colors.textStrong }]}>{agentMoney(total, task.currency)}</Text>
          </View>
          <Text style={w.caption}>{membership ? String(quote.offer_terms ?? 'Eligibility required') :
            index === 0 ? `Lowest total · ${comparable.length > 1 ? 'includes shipping' : 'one comparable price'}` :
            best === total ? 'Tied for lowest · includes shipping' : typeof best === 'number' ? `${agentMoney(total - best, task.currency)} more · includes shipping` : 'Includes shipping'}</Text>
          <SourceLink url={typeof quote.source_url === 'string' ? quote.source_url : null} source={source} />
        </View>;
      })}
    </View>;
  }
  if (task.kind === 'product_research') return <ReviewFindings result={result} productId={task.product_id} />;
  const matches = (entries(result.matches).length ? entries(result.matches) : entries(result.alternatives))
    .filter((item): item is Record<string, unknown> & { product_id: string } => typeof item.product_id === 'string');
  if (!matches.length && typeof result.match_count !== 'number') return null;
  const newMatches = new Set(entries(result.new_matches).map((item) => item.product_id));
  const matchCount = typeof result.match_count === 'number' ? result.match_count : matches.length;
  const isSmartWatch = task.kind === 'need_watch';
  const newCount = typeof result.new_match_count === 'number' ? result.new_match_count : 0;
  const showNew = newCount > 0 && newCount < matchCount;
  return <View style={w.block}>
    <View style={w.between}>
      <Text accessibilityRole='header' style={w.section}>{isSmartWatch ? `${matchCount.toLocaleString('en-US')} ${matchCount === 1 ? 'match' : 'matches'}` : 'Alternatives'}</Text>
      {(showNew || (isSmartWatch && simulated)) && <Text style={w.caption}>
        {[showNew && `${newCount.toLocaleString('en-US')} new`, isSmartWatch && simulated && 'Simulated prices'].filter(Boolean).join(' · ')}
      </Text>}
    </View>
    {matches.length === 0 && matchCount > 0 && <Text style={w.caption}>Match details are unavailable.</Text>}
    <View style={shoppingProductStyles.grid}>
      {matches.slice(0, matchLimit).map((item) => {
        const id = item.product_id;
        const quoted = typeof item.total_minor === 'number';
        const price = quoted ? Number(item.total_minor) : typeof item.reference_price_minor === 'number' ? item.reference_price_minor
          : typeof item.reference_price === 'number' ? Math.round(item.reference_price * 100) : undefined;
        const detail = [price != null && (quoted ? 'With shipping' : 'Catalog price'),
          typeof item.rating === 'number' && item.rating > 0 && `${item.rating.toFixed(1)} ★`].filter(Boolean).join(' · ');
        return <View key={id} style={shoppingProductStyles.column}>
          <ShoppingResultProduct id={id} title={String(item.title ?? id)}
            price={price == null ? undefined : agentMoney(price, typeof item.currency === 'string' ? item.currency : task.currency)}
            detail={detail} note={showNew && newMatches.has(id) ? 'New match' : undefined} />
        </View>;
      })}
    </View>
    {matches.length > matchLimit && <Action label='Show more matches' icon='chevron-down-outline' onPress={() => setMatchLimit((value) => value + 6)} />}
  </View>;
}

function ReviewFindings({ result, productId }: { result: Record<string, unknown>; productId?: string | null }) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const layout = useMotionLayout();
  const [showExcerpts, setShowExcerpts] = useState(false);
  const [showThemes, setShowThemes] = useState(false);
  const ratingCounts = new Map(entries(result.rating_distribution)
    .filter((item) => typeof item.rating === 'number' && typeof item.count === 'number')
    .map((item) => [Number(item.rating), Number(item.count)]));
  const ratedCount = [5, 4, 3, 2, 1].reduce((total, stars) => total + (ratingCounts.get(stars) ?? 0), 0);
  const marketplaceRating = result.product && typeof result.product === 'object' && 'rating' in result.product
    && typeof result.product.rating === 'number' ? result.product.rating : null;
  const hasRatingSummary = ratedCount > 0 || (marketplaceRating != null && marketplaceRating > 0)
    || typeof result.rating_count === 'number' || typeof result.review_count === 'number';
  const lower = entries(result.negative_themes);
  const higher = entries(result.positive_themes);
  const groups = [
    { label: 'Common concerns', count: result.negative_review_count, range: '1–3', themes: lower },
    { label: 'What shoppers liked', count: result.positive_review_count, range: '4–5', themes: higher },
  ];
  const excerpts = [
    ...entries(result.negative_review_excerpts), ...entries(result.review_excerpts),
    ...[...lower, ...higher].flatMap((theme) => entries(theme.excerpts)),
  ].filter((item): item is Record<string, unknown> & { content: string } => typeof item.content === 'string' && Boolean(item.content.trim()));
  const distinctExcerpts = [...new Map(excerpts.map((item) => [item.content.trim(), item])).values()];
  return <View style={w.block}>
    <Text accessibilityRole='header' style={w.section}>Review findings</Text>
    {hasRatingSummary && <View style={[recordStyles.reviewScore, { backgroundColor: colors.surfaceMuted }]}>
      {marketplaceRating != null && marketplaceRating > 0 && <View style={recordStyles.ratingHeadline}>
        <Text style={[recordStyles.ratingValue, { color: colors.textStrong }]} accessibilityLabel={`${marketplaceRating.toFixed(1)} out of 5`}>{marketplaceRating.toFixed(1)}</Text>
        <UiIcon name='star' size={18} color={colors.brandInk} />
      </View>}
      {typeof result.rating_count === 'number' && <Text style={w.caption}>{result.rating_count.toLocaleString('en-US')} marketplace ratings</Text>}
      {ratedCount > 0 && <View style={recordStyles.ratingRows}>
        {[5, 4, 3, 2, 1].map((stars) => {
          const count = ratingCounts.get(stars) ?? 0;
          return <View key={stars} accessible accessibilityLabel={`${stars} ${stars === 1 ? 'star' : 'stars'}, ${count} archived reviews`} style={recordStyles.ratingRow}>
            <Text style={[recordStyles.starLabel, { color: colors.textSecondary }]}>{stars}★</Text>
            <View style={[recordStyles.ratingBar, { backgroundColor: colors.border }]}>
              <View style={[recordStyles.ratingFill, { width: `${count / ratedCount * 100}%`, backgroundColor: colors.brand }]} />
            </View>
            <Text style={[recordStyles.ratingCount, { color: colors.textSecondary }]}>{count.toLocaleString('en-US')}</Text>
          </View>;
        })}
      </View>}
      {typeof result.review_count === 'number' ? <Text style={w.caption}>{result.review_count.toLocaleString('en-US')} archived reviews analyzed</Text>
        : ratedCount > 0 && <Text style={w.caption}>{ratedCount.toLocaleString('en-US')} archived reviews with ratings</Text>}
    </View>}
    {groups.map(({ label, count, range, themes }) => (themes.length > 0 || typeof count === 'number') && <View key={label} style={recordStyles.reviewThemes}>
      <Text accessibilityRole='header' style={w.rowTitle}>{label}</Text>
      {typeof count === 'number' && <Text style={w.caption}>{count.toLocaleString('en-US')} archived {range}-star reviews checked for recurring phrases</Text>}
      {themes.length === 0 && <Text style={w.caption}>No matching phrases in these reviews.</Text>}
      {(showThemes ? themes : themes.slice(0, 3)).map((theme, index) => {
        const countLabel = typeof theme.review_count === 'number' ? `${theme.review_count} ${theme.review_count === 1 ? 'review' : 'reviews'}` : null;
        return <View key={`${String(theme.label)}:${index}`} style={[recordStyles.themeRow, { borderColor: colors.border }]}>
          <Text style={[w.rowTitle, { flex: 1 }]}>{String(theme.label)}</Text>
          {countLabel && <Text style={[w.caption, { fontWeight: '700' }]}>{countLabel}</Text>}
        </View>;
      })}
    </View>)}
    {groups.some(({ themes }) => themes.length > 3) && <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: showThemes }}
      style={recordStyles.disclosure} onPress={() => { layout(); setShowThemes((open) => !open); }}>
      <Text style={[w.rowTitle, { color: colors.brandInk }]}>{showThemes ? 'Show top themes' : 'Show all review themes'}</Text>
      <UiIcon name={showThemes ? 'chevron-up' : 'chevron-down'} size={16} color={colors.brandInk} />
    </MotionPressable>}
    {distinctExcerpts.length > 0 && <View style={recordStyles.reviewThemes}>
      <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: showExcerpts }}
        style={recordStyles.disclosure} onPress={() => { layout(); setShowExcerpts((open) => !open); }}>
        <Text style={w.rowTitle}>{showExcerpts ? 'Hide review excerpts' : 'Read review excerpts'} · {distinctExcerpts.length}</Text>
        <UiIcon name={showExcerpts ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} />
      </MotionPressable>
      {showExcerpts && distinctExcerpts.map((review, index) => <View key={`${String(review.id ?? 'excerpt')}:${index}`}
        style={[recordStyles.finding, { backgroundColor: colors.surfaceMuted }]}>
        <Text style={w.caption}>{typeof review.rating === 'number' ? `${review.rating} / 5 · ` : ''}Archived customer review</Text>
        <Text selectable style={w.body}>{review.content.trim()}</Text>
      </View>)}
    </View>}
    {productId && <Action label='Read product reviews' icon='star-outline'
      onPress={() => router.push({ pathname: '/product/[id]', params: { id: productId } })} />}
  </View>;
}

function watchCategory(category?: string | null) {
  if (!category?.startsWith('path:')) return category;
  try {
    const path: unknown = JSON.parse(category.slice(5));
    return Array.isArray(path) && typeof path.at(-1) === 'string' ? String(path.at(-1)) : null;
  } catch {
    return null;
  }
}

function WatchCriteria({ task, onEdit }: { task: AgentTask; onEdit?: () => void }) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const category = watchCategory(task.category);
  const details = [...new Set([task.query, category?.toLowerCase() !== task.query?.toLowerCase() && category,
    task.target_price_minor != null && `${task.target_exclusive ? 'Under' : 'Up to'} ${agentMoney(task.target_price_minor, task.currency)}`,
    task.min_price_minor != null && `From ${agentMoney(task.min_price_minor, task.currency)}`,
    task.min_rating != null && `${task.rating_exclusive ? 'Above' : 'At least'} ${task.min_rating} ★`,
    ...(task.brands ?? []), ...(task.required_specs ?? []), task.use_case].filter(Boolean))];
  return details.length > 0 || onEdit ? <View style={recordStyles.criteria}>
    <View style={recordStyles.conditions}>{details.map((item, index) => (
      <Text key={`${item}:${index}`} style={[recordStyles.condition, { color: colors.textStrong, backgroundColor: colors.surfaceMuted }]}>{item}</Text>
    ))}</View>
    {onEdit && <MotionPressable accessibilityRole='button' accessibilityLabel='Edit conditions' style={recordStyles.criteriaEdit} onPress={onEdit}>
      <UiIcon name='options-outline' size={19} color={colors.brandInk} />
    </MotionPressable>}
  </View> : null;
}
type Mode = 'read' | 'edit' | 'target' | 'delete' | 'cancel' | 'savings' | 'purchase';

function today() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

export function TaskRecord({ id, changed, removed, editRequested, onEditConsumed, onOpenAdjustmentPurchase, renderPage }: {
  id: string;
  changed: (task: AgentTask) => void;
  removed: () => void;
  editRequested?: boolean;
  onEditConsumed?: () => void;
  onOpenAdjustmentPurchase?: (task: AgentTask, observation: AgentObservation) => void;
  renderPage?: (content: ReactNode, footer?: ReactNode) => ReactNode;
}) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const animateLayout = useMotionLayout();
  const { agentApi, stagePickiProducts, getProduct, ensureProduct, selectConversation } = usePickMate();
  const { data, setData, error, refresh } = useWorkspaceData(useCallback(() => agentApi.agentTask(id), [agentApi, id]));
  const [mode, setMode] = useState<Mode>('read');
  const [feedback, setFeedback] = useState<{ message: string; success: boolean; section: 'summary' | 'settings' }>();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [amount, setAmount] = useState('');
  const [purchaseOn, setPurchaseOn] = useState(today);
  const [purchases, setPurchases] = useState<OwnedProduct[]>([]);
  const [recordedPurchase, setRecordedPurchase] = useState<OwnedProduct>();
  const [runLimit, setRunLimit] = useState(3);
  const [offerLimit, setOfferLimit] = useState(3);
  const [observationsOpen, setObservationsOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const series = useMemo(() => data ? observedPriceSeries(data.task, data.runs, data.observations) : [], [data]);
  const simulated = data?.task.quote_mode === 'simulated';
  const taskStatus = data?.task.status;
  const pollSimulation = simulated && taskStatus !== 'completed' && taskStatus !== 'paused' && mode === 'read' && !saving;
  useFocusEffect(useCallback(() => {
    if (!pollSimulation) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [pollSimulation, refresh]));
  const feedbackSection = ['savings', 'cancel', 'delete'].includes(mode) ? 'settings' : 'summary';
  const taskKind = data?.task.kind;
  const canEdit = taskKind != null && (
    ['price_tracking', 'price_comparison', 'price_adjustment', 'stock_tracking', 'alternative_monitoring', 'need_watch', 'reminder'].includes(taskKind) ||
    Boolean(data?.task.due_at)
  );
  const loadedId = data?.task.id;
  const groupIds = data?.task.product_ids;
  const requestedProducts = useRef(new Set<string>());
  useEffect(() => {
    for (const productId of groupIds ?? []) {
      if (getProduct(productId) || requestedProducts.current.has(productId)) continue;
      requestedProducts.current.add(productId);
      void ensureProduct(productId).catch(() => requestedProducts.current.delete(productId));
    }
  }, [ensureProduct, getProduct, groupIds]);
  useEffect(() => {
    if (!editRequested || loadedId !== id) return;
    if (canEdit) {
      animateLayout();
      setMode('edit');
      setFeedback(undefined);
    }
    onEditConsumed?.();
  }, [animateLayout, canEdit, editRequested, id, loadedId, onEditConsumed]);

  function show(next: Mode) {
    animateLayout();
    setFeedback(undefined);
    setMode(next);
  }
  function receive(task: AgentTask, message: string) {
    animateLayout();
    setData((previous) => previous && { ...previous, task });
    changed(task);
    setMode('read');
    setFeedback({ message, success: true, section: feedbackSection });
    acknowledgeAction();
    void refresh();
  }
  async function mutate(write: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setFeedback(undefined);
    try {
      await write();
    } catch (failure) {
      setFeedback({ message: messageFor(failure), success: false, section: feedbackSection });
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  function apply(patch: AgentTaskPatch, message: string) {
    return mutate(async () => receive(await agentApi.updateAgentTask(id, patch), message));
  }
  function remove() {
    return mutate(async () => {
      await agentApi.deleteAgentTask(id);
      acknowledgeAction();
      removed();
    });
  }
  function page(content: ReactNode, footer?: ReactNode) {
    return renderPage ? renderPage(content, footer) : content;
  }
  if (!data || data.task.id !== id) return page(<LoadState error={error} retry={() => void refresh()} />);

  const { task, observations } = data;
  const runs = data.runs.filter((run) => run.status !== 'observed');
  const adjustment = task.kind === 'price_adjustment';
  const alternatives = task.kind === 'alternative_monitoring';
  const price = task.kind === 'price_tracking' || task.kind === 'price_comparison' || adjustment;
  const watch = task.kind === 'price_tracking';
  const nativeWatch = watch && Boolean(renderPage);
  const nativeSmartWatch = task.kind === 'need_watch' && Boolean(renderPage);
  const findingMode = Boolean(renderPage) && ['price_comparison', 'cart_deals', 'product_research', 'need_watch', 'alternative_search', 'alternative_monitoring'].includes(task.kind);
  const finding = findingMode ? runs.find((run) => run.status === 'succeeded' && run.result) : undefined;
  const expandable = nativeWatch || Boolean(finding) || (Boolean(renderPage) && task.kind === 'need_watch');
  const offer = price || task.kind === 'stock_tracking';
  const groupWatch = Boolean(task.product_ids?.length && task.product_ids.length > 1);
  const watchedProducts = groupWatch ? (task.product_ids ?? []).flatMap((productId) => getProduct(productId) ?? []) : [];
  const distinctBrands = new Set(watchedProducts.map((product) => product.brand)).size === watchedProducts.length;
  const chartSeries = groupWatch ? series.map((entry) => {
    const product = watchedProducts.find((item) => item.id === entry.productId);
    return product ? { ...entry, label: product.name, shortLabel: distinctBrands ? product.brand || product.name : product.name } : entry;
  }) : series;
  const isReminder = ['reminder', 'return_reminder', 'warranty_reminder', 'replenishment'].includes(task.kind);
  const completed = task.status === 'completed';
  const paused = task.status === 'paused';
  const canMarkPurchased = !completed && !groupWatch && (task.kind === 'price_tracking' || task.kind === 'stock_tracking');
  const unavailable = !simulated && offer && task.status === 'blocked' && /not configured|provider|data source/i.test(runs[0]?.message || '');
  const adjustmentQuote = onOpenAdjustmentPurchase ? priceAdjustmentObservation(data) : undefined;
  const recentPoints = series[0]?.points;
  const lastPoint = recentPoints?.[recentPoints.length - 1];
  const previousPoint = recentPoints?.[recentPoints.length - 2];
  const delta = lastPoint && previousPoint && lastPoint.amount === task.current_price_minor
    ? lastPoint.amount - previousPoint.amount : null;
  const targetDistance = task.current_price_minor != null && task.target_price_minor != null
    ? task.current_price_minor - task.target_price_minor : null;
  const targetLabel = targetDistance == null ? '' : targetDistance === 0 ? 'At target'
    : `${agentMoney(Math.abs(targetDistance), task.currency)} ${targetDistance < 0 ? 'below target' : 'above target'}`;
  const productUrl = task.product_url ? ownedProductLink(task.product_url)?.href : undefined;
  const taskName = task.product_name || task.title;
  const latestLabel = ['blocked', 'failed'].includes(task.status) ? 'Last attempt' : 'Last checked';
  const generatedTitle = `${taskKinds[task.kind]} · ${taskName}`.slice(0, 240);
  const hasCustomTitle = task.product_name && ![taskName, generatedTitle, `Track ${taskName}`].includes(task.title);

  async function findMatchingPurchases() {
    setPurchases([]);
    const records = await agentApi.listOwnedProducts();
    const matching = records.filter((record) => (
      (task.product_id && record.catalog_product_id === task.product_id) ||
      (productUrl && record.product_url === productUrl)
    ));
    setPurchases(matching);
  }
  function openPurchase() {
    show('purchase');
    setAmount('');
    setPurchaseOn(today());
    if (!recordedPurchase) void findMatchingPurchases().catch(() => {});
  }
  function finishPurchase(existing?: OwnedProduct) {
    return mutate(async () => {
      const existingRecord = recordedPurchase ?? existing;
      if (existingRecord) {
        setRecordedPurchase(existingRecord);
      } else {
        const amountMinor = amount.trim() ? ownedProductMinorAmount(amount, task.currency) : null;
        if (amount.trim() && amountMinor == null) throw Error(`Enter a valid amount for ${task.currency}.`);
        if (!ownedProductDate(purchaseOn)) throw Error('Enter the purchase date as YYYY-MM-DD.');
        try {
          const record = await agentApi.createOwnedProduct({
            name: taskName.slice(0, 160),
            purchased_on: purchaseOn,
            amount_minor: amountMinor,
            currency: amountMinor == null ? null : task.currency,
            catalog_product_id: task.product_id || null,
            product_url: productUrl ?? null,
          });
          setRecordedPurchase(record);
        } catch (failure) {
          // A lost response can still leave a saved purchase. Offer matching records before another submission.
          await findMatchingPurchases().catch(() => {});
          throw failure;
        }
      }
      const updated = await agentApi.updateAgentTask(id, { status: 'completed' });
      receive(updated, 'Purchase recorded. Tracking ended.');
    });
  }

  if (mode === 'edit') {
    return page(<TaskEditor task={task} cancel={() => show('read')} done={(_, updated) => receive(updated, 'Task updated.')} />);
  }
  if (mode === 'target') {
    return page(<View style={w.block}>
      <Text accessibilityRole='header' style={w.section}>Edit target</Text>
      <Field label={`Target price (${task.currency})`} value={amount} onChange={setAmount} numeric />
      {feedback && <Feedback {...feedback} />}
      <View style={w.row}>
        <Action primary label='Save target' disabled={saving} onPress={() => {
          const target = ownedProductMinorAmount(amount, task.currency);
          if (target == null || target <= 0) {
            setFeedback({ message: 'Enter a target price above zero.', success: false, section: 'summary' });
            return;
          }
          void apply({ target_price_minor: target }, 'Target updated.');
        }} />
        <Action label='Cancel' disabled={saving} onPress={() => show('read')} />
      </View>
      <Action label='Edit all conditions' icon='options-outline' disabled={saving} onPress={() => show('edit')} />
    </View>);
  }

  const latestWatchRun = groupWatch ? runs.find((run) => Array.isArray(run.result?.triggered_product_ids)) : undefined;
  const reachedProductIds = Array.isArray(latestWatchRun?.result?.triggered_product_ids)
    ? latestWatchRun.result.triggered_product_ids.filter((value): value is string => typeof value === 'string') : [];
  const footer = nativeWatch && !completed && mode === 'read' ? <WatchFooter saving={saving}
    onChange={() => {
      setAmount(task.target_price_minor == null ? '' : ownedProductAmount(task.target_price_minor, task.currency));
      show('target');
    }} /> : undefined;

  const purchaseForm = mode === 'purchase' && (
    <Reveal style={[recordStyles.subpanel, { backgroundColor: colors.surfaceMuted }]}>
      <Text style={w.rowTitle}>Record purchase</Text>
      {recordedPurchase ? (
        <Text style={w.body}>This purchase is saved. Finish tracking to stop future checks.</Text>
      ) : (
        <>
          <Text style={w.body}>Save your purchase and finish this watch.</Text>
          <Field label='Purchase date (YYYY-MM-DD)' value={purchaseOn} onChange={setPurchaseOn} />
          <Field label={`Purchase total (${task.currency})`} value={amount} onChange={setAmount} placeholder='Optional' numeric />
          {purchases.length > 0 && (
            <View style={w.block}>
              <Text style={w.caption}>Already recorded?</Text>
              {purchases.map((record) => (
                <Action
                  key={record.id}
                  label={['Use existing purchase', record.purchased_on, record.merchant, record.amount_minor == null ? null : agentMoney(record.amount_minor, record.currency ?? task.currency)].filter(Boolean).join(' · ')}
                  disabled={saving}
                  onPress={() => void finishPurchase(record)}
                />
              ))}
            </View>
          )}
        </>
      )}
      <View style={w.row}>
        <Action primary label={recordedPurchase ? 'Finish tracking' : 'Save purchase'} disabled={saving} onPress={() => void finishPurchase()} />
        <Action label='Close' disabled={saving} onPress={() => show('read')} />
      </View>
    </Reveal>
  );

  return page(
    <Reveal phase='page' style={nativeWatch || findingMode ? recordStyles.watchPage : [w.panel, recordStyles.panel]}>
      {error ? <LoadState error={error} retry={() => void refresh()} /> : null}
      <View style={w.block}>
        {nativeWatch ? <PriceWatch task={task} series={chartSeries} reachedProductIds={reachedProductIds} /> : <>
        {!nativeSmartWatch && !(task.kind === 'cart_deals' && finding) && <View style={recordStyles.hero}>
          {(!findingMode || task.product_id) && <TaskThumbnail task={groupWatch && !task.product_id ? { ...task, product_id: task.product_ids?.[0] } : task} />}
          <View style={w.shrink}>
            {!groupWatch && !findingMode && <Text style={w.eyebrow}>{watch ? 'PRICE WATCH' : taskKinds[task.kind].toUpperCase()}</Text>}
            <Text accessibilityRole='header' accessibilityLabel={taskName} style={w.section} numberOfLines={2}>{price ? taskDisplayName(task) : taskName}</Text>
            <View style={recordStyles.heroMeta}>
              <Status status={task.status} kind={task.kind} waiting={isWaitingForPrice(task)} />
              {simulated && watch && <Text style={[recordStyles.sourceLabel, { color: colors.brandInk }]}>Simulated market</Text>}
            </View>
          </View>
          {price && !completed && <MotionPressable accessibilityRole='button' accessibilityLabel={paused ? 'Resume' : 'Pause'}
            disabled={saving} accessibilityState={{ disabled: saving }} style={[recordStyles.watchControl, { backgroundColor: colors.surfaceMuted }]}
            onPress={() => void apply({ status: paused ? 'active' : 'paused' }, paused ? 'Task resumed.' : 'Task paused.')}>
            <UiIcon name={paused ? 'play-outline' : 'pause-outline'} size={20} color={colors.textStrong} />
          </MotionPressable>}
        </View>}
        {simulated && !watch && !nativeSmartWatch && !(task.kind === 'cart_deals' && finding) && <View style={w.row}>
          <UiIcon name='flask-outline' size={16} color={colors.brandInk} />
          <Text style={[w.rowTitle, { color: colors.brandInk }]}>Simulated market</Text>
        </View>}
        {hasCustomTitle && <Text style={w.body}>{task.title}</Text>}
        {unavailable && <Text style={w.caption}>Waiting for a verified merchant data source.</Text>}
        {groupWatch && <Text style={w.caption}>Any watched product can trigger an alert.</Text>}
        {price && !finding && (
          <View style={[recordStyles.priceMetrics, { backgroundColor: colors.surfaceMuted }]}>
            <View style={recordStyles.metric}>
              <Text style={w.caption}>{groupWatch ? 'Lowest current price' : simulated ? 'Current simulated price' : 'Last verified price'}</Text>
              <Reveal playKey={task.current_price_minor ?? -1}>
                <Text style={[recordStyles.price, recordStyles.currentPrice, { color: colors.textStrong }]}>{agentMoney(task.current_price_minor, task.currency)}</Text>
              </Reveal>
              {watch && targetLabel ? <View style={[recordStyles.targetBadge, { backgroundColor: (targetDistance ?? 0) <= 0 ? colors.successSoft : colors.surfaceRaised }]}>
                <UiIcon name={(targetDistance ?? 0) <= 0 ? 'checkmark-circle-outline' : 'flag-outline'} size={13}
                  color={(targetDistance ?? 0) <= 0 ? colors.success : colors.textSecondary} />
                <Text style={[recordStyles.targetText, { color: (targetDistance ?? 0) <= 0 ? colors.success : colors.textSecondary }]}>{targetLabel}</Text>
              </View> : delta != null && delta !== 0 && (
                <Text style={[w.caption, { color: delta < 0 ? colors.success : colors.textSecondary }]}>
                  {delta < 0 ? 'Down ' : 'Up '}{agentMoney(Math.abs(delta), task.currency)} since previous observation
                </Text>
              )}
            </View>
            {(adjustment || task.kind !== 'price_comparison' || task.target_price_minor != null) && (
              <View style={recordStyles.metric}>
                <Text style={w.caption}>{adjustment ? 'Recorded paid price' : 'Target price'}</Text>
                <Reveal playKey={adjustment ? task.paid_price_minor ?? -1 : task.target_price_minor ?? -1}>
                  <Text style={[recordStyles.price, { color: colors.textStrong }]}>
                    {agentMoney(adjustment ? task.paid_price_minor : task.target_price_minor, task.currency)}
                  </Text>
                </Reveal>
                {watch && canEdit && <MotionPressable accessibilityRole='button' accessibilityLabel='Edit target' disabled={saving}
                  onPress={() => show('edit')} style={recordStyles.inlineEdit}>
                  <UiIcon name='create-outline' size={15} color={colors.brandInk} />
                  <Text style={[recordStyles.targetText, { color: colors.brandInk }]}>Edit target</Text>
                </MotionPressable>}
              </View>
            )}
          </View>
        )}
        {price && !finding && (
          <View style={[recordStyles.section, { borderColor: colors.border }]}>
            <Text accessibilityRole='header' style={w.section}>Price history</Text>
            <PriceChart series={chartSeries} currency={task.currency} target={task.target_price_minor} simulated={simulated} inlineReadout={watch}
              sourceLink={(url) => <SourceLink key={url} url={url} />} />
            <View style={w.row}>
              {task.starting_price_minor != null && <Text style={w.caption}>Starting price {agentMoney(task.starting_price_minor, task.currency)}</Text>}
              {task.lowest_price_minor != null && <Text style={w.caption}>Observed low {agentMoney(task.lowest_price_minor, task.currency)}</Text>}
            </View>
          </View>
        )}
        {!finding && !nativeSmartWatch && <View style={w.between}>
          <Text style={w.caption}>{task.last_run_at ? `${latestLabel} ${dateTime(task.last_run_at)}` : 'Awaiting the first check'}</Text>
          {task.next_run_at && <Text style={w.caption}>Next check {dateTime(task.next_run_at)}</Text>}
        </View>}
        </>}
        {nativeSmartWatch && <View style={recordStyles.smartHeading}>
          <View style={w.between}>
            <Text accessibilityRole='header' style={[w.section, recordStyles.smartTitle]}>Smart Watch</Text>
            {task.status !== 'active' && <Status status={task.status} kind={task.kind} />}
          </View>
          <WatchCriteria task={task} onEdit={canEdit && !saving ? () => show('edit') : undefined} />
          {!finding && <Text style={w.caption}>Awaiting matches{simulated ? ' · Simulated prices' : ''}</Text>}
        </View>}
        {finding && <LatestFinding task={task} run={finding} />}
        <View style={w.row}>
          {isReminder && !completed && <>
            <Action label='Complete' icon='checkmark-outline' disabled={saving} onPress={() => void apply({ status: 'completed' }, 'Reminder completed.')} />
            <Action label='Delay by 1 hour' icon='time-outline' disabled={saving || paused}
              onPress={() => {
                const scheduled = Date.parse(task.next_run_at ?? '');
                const next = new Date(Math.max(Date.now(), Number.isFinite(scheduled) ? scheduled : 0) + 3600_000).toISOString();
                void apply({ snoozed_until: next }, 'Reminder moved one hour later.');
              }} />
          </>}
          {task.kind === 'product_research' && task.product_id && <Action label='Continue in Chat' icon='chatbubble-outline' onPress={() => {
            if (!task.product_id) return;
            stagePickiProducts([task.product_id]);
            router.push({ pathname: '/ai', params: { view: 'chat' } });
          }} />}
          {canMarkPurchased && !nativeWatch && <Action label='Mark purchased' icon='checkmark-outline' disabled={saving} onPress={openPurchase} />}
          {canEdit && !watch && !nativeSmartWatch && (
            <Action label='Edit conditions' icon='create-outline' disabled={saving} onPress={() => show('edit')} />
          )}
          {!completed && !price && (
            <Action
              label={paused ? 'Resume' : 'Pause'}
              icon={paused ? 'play-outline' : 'pause-outline'}
              disabled={saving}
              onPress={() => void apply({ status: paused ? 'active' : 'paused' }, paused ? 'Task resumed.' : 'Task paused.')}
            />
          )}
        </View>
        {!nativeWatch && purchaseForm}
        {adjustmentQuote && onOpenAdjustmentPurchase && (
          <Action label='View purchase' disabled={saving} onPress={() => onOpenAdjustmentPurchase(task, adjustmentQuote)} />
        )}
        {feedback?.section === 'summary' ? (
          <Feedback {...feedback} />
        ) : null}
      </View>

      {expandable && <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: detailsOpen }}
        onPress={() => { animateLayout(); setDetailsOpen((open) => !open); }}
        style={[recordStyles.disclosure, recordStyles.section, { borderColor: colors.border }]}>
        <Text style={w.rowTitle}>{nativeWatch ? 'Watch details' : 'Task details'}</Text>
        <UiIcon name={detailsOpen ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textSecondary} />
      </MotionPressable>}
      {(!expandable || detailsOpen) && <>
      {nativeWatch && !completed && <Action label={paused ? 'Resume watch' : 'Pause watch'} icon={paused ? 'play-outline' : 'pause-outline'}
        disabled={saving} onPress={() => void apply({ status: paused ? 'active' : 'paused' }, paused ? 'Watch resumed.' : 'Watch paused.')} />}
      {(task.conversation_id || task.related_task_ids?.length) ? <View style={[recordStyles.section, { borderColor: colors.border }]}>
        <Text accessibilityRole='header' style={w.section}>Related work</Text>
        {task.conversation_id && <Action icon='chatbubble-outline' label='Open conversation' onPress={() => {
          const conversationId = task.conversation_id;
          if (conversationId) void selectConversation(conversationId).then(() => router.push({ pathname: '/ai', params: { view: 'chat' } }));
        }} />}
        {task.related_task_ids?.map((taskId, index) => <Action key={taskId} icon='link-outline'
          label={task.related_task_ids!.length > 1 ? `Open linked task ${index + 1}` : 'Open linked task'}
          onPress={() => router.push({ pathname: '/ai', params: { view: 'tasks', taskId } })} />)}
      </View> : null}
      {offer && (
        <View style={[recordStyles.section, { borderColor: colors.border }]}>
          {watch ? <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: observationsOpen }}
            onPress={() => { animateLayout(); setObservationsOpen((current) => !current); }} style={recordStyles.disclosure}>
            <Text accessibilityRole='header' style={w.section}>{nativeWatch ? 'Price Details' : simulated ? 'Simulated Prices' : 'Available Prices'}</Text>
            <UiIcon name={observationsOpen ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textSecondary} />
          </MotionPressable> : <Text accessibilityRole='header' style={w.section}>{simulated ? 'Simulated Prices' : 'Available Prices'}</Text>}
          {(!watch || observationsOpen) && <>
          {!observations.length && <Text style={w.body}>{simulated ? 'No simulated offers recorded yet.' : 'No verified offers recorded.'}</Text>}
          {observations.slice(0, offerLimit).map((observation) => (
            <View key={observation.id} style={[recordStyles.offer, { borderColor: colors.border }]}>
              <View style={w.between}>
                <Text style={w.rowTitle}>{observation.merchant}</Text>
                <Text style={[w.rowTitle, recordStyles.offerPrice]}>{agentMoney(observation.total_minor ?? observation.price_minor, observation.currency)}</Text>
              </View>
              {groupWatch && observation.product_id && <Text style={w.caption}>{getProduct(observation.product_id)?.name ?? observation.product_id}</Text>}
              <Text style={w.caption}>
                {observation.total_minor == null ? 'Listed price · Total unavailable' : 'Recorded total · Item ' + agentMoney(observation.price_minor, observation.currency)}
                {' · '}
                {observation.shipping_minor == null ? 'Shipping unknown' : 'Shipping ' + agentMoney(observation.shipping_minor, observation.currency)}
                {' · '}
                {observation.in_stock == null ? 'Stock unknown' : observation.in_stock ? 'In stock' : 'Out of stock'}
              </Text>
              {(observation.variant || observation.condition) && (
                <Text style={w.caption}>{[observation.variant, observation.condition].filter(Boolean).join(' · ')}</Text>
              )}
              {observation.offer_terms && <Text style={w.caption}>Price conditions · {observation.offer_terms}</Text>}
              <Text style={w.caption}>{!nativeWatch && (marketSourceIsSimulated(observation.source) ? 'Simulated market · ' : `${observation.source.replace(/_/g, ' ')} · `)}{dateTime(observation.observed_at)}</Text>
              <SourceLink url={observation.source_url} source={observation.source} />
            </View>
          ))}
          {observations.length > offerLimit && <Action label='More observations' onPress={() => setOfferLimit((limit) => limit + 10)} />}
          </>}
        </View>
      )}

      <View style={[recordStyles.section, { borderColor: colors.border }]}>
        <Text accessibilityRole='header' style={w.section}>Check history</Text>
        {!runs.length && <Text style={w.body}>Awaiting the first run.</Text>}
        {runs.slice(0, runLimit).map((run) => (
          <View key={run.id} style={recordStyles.activity}>
            <View style={recordStyles.timeline}>
              <View style={[recordStyles.activityDot, { backgroundColor: run.status === 'succeeded' ? colors.success : run.status === 'failed' ? colors.danger : colors.textSecondary }]} />
              <View style={[recordStyles.activityLine, { backgroundColor: colors.chartGrid }]} />
            </View>
            <View style={recordStyles.activityBody}>
              <DetailLine label={dateTime(run.started_at)} value={run.status.replace(/_/g, ' ')} />
              {run.message && <Text style={w.body}>{run.message}</Text>}
              <RunResult run={run} />
              <Text style={w.caption}>
                {[run.source?.replace(/_/g, ' '), run.finished_at && 'Finished ' + dateTime(run.finished_at)].filter(Boolean).join(' · ')}
              </Text>
            </View>
          </View>
        ))}
        {runs.length > runLimit && <Action label='More runs' onPress={() => setRunLimit((limit) => limit + 10)} />}
      </View>

      <View style={[recordStyles.section, { borderColor: colors.border }]}>
        <Text accessibilityRole='header' style={w.section}>Task settings</Text>
        <View style={recordStyles.settings}>
          {task.merchant && <DetailLine label='Merchant' value={task.merchant} />}
          {task.variant && <DetailLine label='Model or variant' value={task.variant} />}
          {task.condition && <DetailLine label='Condition' value={task.condition} />}
          {task.threshold_percent != null && <DetailLine label='Alert on a drop of' value={`${task.threshold_percent}%`} />}
          {task.due_at && <DetailLine label={reminderRepeat(task) ? 'First reminder' : task.kind === 'reminder' ? 'Scheduled for' : 'Deadline'} value={dateTime(task.due_at)} />}
          {reminderRepeat(task) ? <DetailLine label='Repeats' value={reminderRepeat(task)} /> : null}
          {alternatives && task.target_price_minor != null && <DetailLine label='Maximum catalog price' value={agentMoney(task.target_price_minor, task.currency)} />}
          {nativeSmartWatch && task.last_run_at && <DetailLine label={latestLabel} value={dateTime(task.last_run_at)} />}
          {nativeSmartWatch && task.next_run_at && <DetailLine label='Next check' value={dateTime(task.next_run_at)} />}
          <DetailLine label='Created' value={dateTime(task.created_at)} />
          <DetailLine label='Updated' value={dateTime(task.updated_at)} />
          {!simulated && task.confirmed_savings_minor != null && <DetailLine label='Savings you confirmed' value={agentMoney(task.confirmed_savings_minor, task.currency)} />}
        </View>
        {task.product_id && (
          <Action
            icon='cube-outline'
            label='View catalog product'
            onPress={() => { if (task.product_id) router.push({ pathname: '/product/[id]', params: { id: task.product_id } }); }}
          />
        )}
        <SourceLink url={task.product_url} />
        <View style={w.row}>
          {canMarkPurchased && nativeWatch && <Action label='Mark purchased' icon='checkmark-outline' disabled={saving} onPress={openPurchase} />}
          {price && !simulated && (
            <Action label='Confirm savings' disabled={saving} onPress={() => {
              show('savings');
              setAmount(task.confirmed_savings_minor == null ? '' : ownedProductAmount(task.confirmed_savings_minor, task.currency));
            }} />
          )}
          {!completed && <Action label='Cancel task' disabled={saving} onPress={() => show('cancel')} />}
          <Action label='Delete' disabled={saving} onPress={() => show('delete')} />
        </View>
        {nativeWatch && purchaseForm}
        {(mode === 'delete' || mode === 'cancel') && (
          <Reveal style={[recordStyles.subpanel, { backgroundColor: colors.surfaceMuted }]}>
            <Text style={w.body}>
              {mode === 'delete' ? 'Delete this task and its execution history?' : 'End future checks and keep this task in Completed?'}
            </Text>
            <View style={w.row}>
              <Action primary label={mode === 'delete' ? 'Delete task' : 'End task'} disabled={saving}
                onPress={() => mode === 'delete' ? void remove() : void apply({ status: 'completed' }, 'Task ended.')} />
              <Action label='Keep task' disabled={saving} onPress={() => show('read')} />
            </View>
          </Reveal>
        )}
        {mode === 'savings' && (
          <Reveal style={[recordStyles.subpanel, { backgroundColor: colors.surfaceMuted }]}>
            <Field label={`Actual savings on your purchase (${task.currency})`} value={amount} onChange={setAmount} numeric />
            <View style={w.row}>
              <Action primary label='Save amount' disabled={saving} onPress={() => {
                const actualSavings = ownedProductMinorAmount(amount, task.currency);
                if (actualSavings == null) {
                  setFeedback({ message: 'Enter the amount you actually saved on the purchase.', success: false, section: 'settings' });
                  return;
                }
                void apply({ confirmed_savings_minor: actualSavings }, 'Confirmed savings saved.');
              }} />
              <Action label='Cancel' disabled={saving} onPress={() => show('read')} />
            </View>
          </Reveal>
        )}
        {feedback?.section === 'settings' ? <Feedback {...feedback} /> : null}
      </View>
      </>}
    </Reveal>, footer
  );
}

function Feedback({ message, success }: { message: string; success: boolean }) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  return (
    <View style={[recordStyles.feedback, { backgroundColor: success ? colors.successSoft : colors.dangerSoft }]}>
      <UiIcon name={success ? 'checkmark-circle-outline' : 'alert-circle-outline'} size={18} color={success ? colors.success : colors.danger} />
      <Text accessibilityLiveRegion='polite' style={[w.body, { color: success ? colors.success : colors.danger, flexShrink: 1 }]}>{message}</Text>
    </View>
  );
}

const recordStyles = StyleSheet.create({
  watchControl: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  panel: { gap: 15, padding: 15, borderRadius: 16 },
  watchPage: { gap: 16 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroMeta: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, alignItems: 'center' },
  sourceLabel: { fontSize: 12, lineHeight: 17, fontWeight: '600' },
  section: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 13, gap: 9 },
  detailValue: { fontSize: 13, flexShrink: 1 },
  priceMetrics: { borderRadius: 15, paddingVertical: 10, paddingHorizontal: 12, gap: 12, flexDirection: 'row', flexWrap: 'wrap' },
  metric: { flexBasis: 105, flexGrow: 1, minWidth: 0, gap: 2 },
  price: { letterSpacing: -0.9, fontSize: 26, lineHeight: 31, fontWeight: '700', fontVariant: ['tabular-nums'] },
  currentPrice: { fontSize: 36, lineHeight: 42, letterSpacing: -1.4 },
  targetBadge: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 10, paddingHorizontal: 6, paddingVertical: 4 },
  targetText: { fontSize: 11, lineHeight: 15, fontWeight: '700' },
  inlineEdit: { alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 },
  disclosure: { minHeight: 44, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  offer: { borderBottomWidth: 1, paddingBottom: 8, gap: 5 },
  offerPrice: { fontVariant: ['tabular-nums'] },
  source: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, minHeight: 40, gap: 6 },
  activity: { flexDirection: 'row', gap: 10 },
  timeline: { alignItems: 'center', width: 12 },
  activityDot: { width: 7, height: 7, borderRadius: 4, marginVertical: 5 },
  activityLine: { width: 1, flex: 1 },
  activityBody: { flex: 1, minWidth: 0, gap: 5 },
  settings: { gap: 9 },
  finding: { borderRadius: 12, padding: 12, gap: 5 },
  smartHeading: { gap: 2 },
  smartTitle: { fontSize: 26, fontWeight: '800', letterSpacing: -0.7 },
  criteria: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  criteriaEdit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  conditions: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  condition: { borderRadius: 8, paddingHorizontal: 9, paddingVertical: 5, fontSize: 12, lineHeight: 16, fontWeight: '600', maxWidth: '100%' },
  reviewScore: { borderRadius: 15, padding: 14, gap: 5 },
  ratingHeadline: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  ratingValue: { fontSize: 38, lineHeight: 42, fontWeight: '800', letterSpacing: -1.4, fontVariant: ['tabular-nums'] },
  ratingRows: { gap: 4, paddingTop: 5, paddingBottom: 4 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  starLabel: { minWidth: 24, fontSize: 12, lineHeight: 17 },
  ratingBar: { flex: 1, height: 6, borderRadius: 3, overflow: 'hidden' },
  ratingFill: { height: '100%', borderRadius: 3 },
  ratingCount: { minWidth: 31, textAlign: 'right', fontSize: 12, lineHeight: 17, fontVariant: ['tabular-nums'] },
  reviewThemes: { gap: 4 },
  themeRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth },
  findingAmount: { fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  subpanel: { gap: 10, borderRadius: 11, paddingVertical: 12, paddingHorizontal: 14 },
  feedback: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9 },
});
