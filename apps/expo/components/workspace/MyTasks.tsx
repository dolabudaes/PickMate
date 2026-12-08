import { Icon as UiIcon } from '../design/Icon';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { agentMoney, isWaitingForPrice, reminderRepeat, type AgentTask } from '../../lib/agentWorkspace';
import { groupMyTasks, sparklinePoints, watchConditionReached, watchProductTitle } from '../../lib/myTasksOverview';
import { observedPriceSeries, type PriceSeries } from '../../lib/observedTrend';
import type { ShoppingPlanSummary } from '../../lib/shoppingPlanner';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { Icon, type IconName } from '../design/Icon';
import { MotionPressable, motion } from '../design/Motion';
import { BrowseSheet } from '../catalog/Browse';
import { PurchaseThumbnail } from './PurchaseSummary';
import { dateTime, LoadState, Page, Status, TaskThumbnail, taskDisplayName, taskIcons, useWorkspaceData } from './Workspace';

const sections = [
  { id: 'attention', title: 'Needs attention' },
  { id: 'watching', title: 'Price Watch' },
  { id: 'smart', title: 'Smart Watch' },
  { id: 'plans', title: 'Shopping Plans' },
  { id: 'reminders', title: 'Reminders' },
  { id: 'progress', title: 'In progress' },
  { id: 'completed', title: 'Completed', collapsed: true },
  { id: 'paused', title: 'Paused', collapsed: true },
] as const;

type SectionId = (typeof sections)[number]['id'];
type Entry = { id: string; at?: string | null; content: ReactNode };

const openChat = () => router.replace({ pathname: '/ai', params: { view: 'chat' } });
const openUpdates = () => router.push({ pathname: '/ai', params: { view: 'updates', fromTasks: '1' } });
const openTask = (taskId: string) => router.push({ pathname: '/ai', params: { view: 'tasks', taskId } });
const openPlan = (planId: string) => router.push({ pathname: '/ai', params: { view: 'tasks', module: 'planner', planId } });
const openModule = (module: string) => router.push({ pathname: '/ai', params: { view: 'tasks', module } });
const sectionModules: Partial<Record<SectionId, string>> = {
  watching: 'price', smart: 'smart', plans: 'planner', reminders: 'reminders',
};
const rowEnter = FadeIn.duration(motion.component);
const rowExit = FadeOut.duration(motion.micro);
const rowLayout = LinearTransition.duration(motion.component);

export function MyTasks({ onChat = openChat, onTools }: { onChat?: () => void; onTools?: () => void } = {}) {
  const { agentApi, openComparison } = usePickMate();
  const { colors } = useDesign();
  const [options, setOptions] = useState(false);
  const home = useWorkspaceData(useCallback(() => agentApi.agentHome(), [agentApi]));
  const plans = useWorkspaceData(useCallback(() => agentApi.shoppingPlans(), [agentApi]));
  const history = useWorkspaceData(useCallback(() => agentApi.comparisons(), [agentApi]));
  const runningSimulation = home.data?.tasks.some((task) => task.quote_mode === 'simulated' && task.status === 'active');
  const refreshHome = home.refresh;
  useFocusEffect(useCallback(() => {
    if (!runningSimulation) return;
    const timer = setInterval(() => void refreshHome(), 5000);
    return () => clearInterval(timer);
  }, [refreshHome, runningSimulation]));
  const refreshAll = () => { void home.refresh(); void plans.refresh(); void history.refresh(); };
  const error = home.error || plans.error || history.error;
  const loading = !home.data || !plans.data || !history.data;
  const taskGroups = groupMyTasks(home.data?.tasks ?? []);
  const smart = taskGroups.watching.filter((task) => task.kind === 'need_watch' || task.kind === 'stock_tracking' || task.kind === 'alternative_monitoring');
  const groups: Record<SectionId, Entry[]> = {
    attention: taskGroups.attention.map((task) => taskEntry(task, 'attention')),
    watching: taskGroups.watching.filter((task) => task.kind === 'price_tracking').map((task) => taskEntry(task, 'watching')),
    smart: smart.map((task) => taskEntry(task, 'smart')),
    plans: [],
    reminders: taskGroups.reminders.map((task) => taskEntry(task, 'reminders')),
    progress: [...taskGroups.progress, ...taskGroups.watching.filter((task) => task.kind === 'price_adjustment')].map((task) => taskEntry(task, 'progress')),
    completed: taskGroups.completed.map((task) => taskEntry(task, 'completed')),
    paused: taskGroups.paused.map((task) => taskEntry(task, 'paused')),
  };

  for (const plan of plans.data ?? []) {
    const completed = plan.item_count > 0 && plan.completed_count === plan.item_count;
    groups[completed ? 'completed' : 'plans'].push({ id: `plan-${plan.id}`, at: plan.updated_at,
      content: <PlanRow plan={plan} /> });
  }
  for (const comparison of history.data ?? []) {
    groups.completed.push({ id: `compare-${comparison.id}`, at: comparison.createdAt,
      content: <OverviewRow title={comparison.title} detail='Saved comparison' at={comparison.createdAt}
        icon='git-compare-outline' onPress={() => openComparison(comparison)} /> });
  }
  for (const section of ['attention', 'completed'] as const) {
    groups[section].sort((a, b) => Date.parse(b.at ?? '') - Date.parse(a.at ?? ''));
  }

  const visibleSections = sections.filter((section) => groups[section.id].length > 0);
  const simulatedCount = taskGroups.watching.filter((task) => task.kind === 'price_tracking' && task.quote_mode === 'simulated').length;
  const canScheduleDigest = Boolean(home.data?.tasks.length)
    && !home.data?.tasks.some((task) => task.kind === 'shopping_digest' && task.status === 'active');

  return <Page flushTop>
    <View style={styles.content}>
      <View style={styles.header}>
        <MotionPressable accessibilityRole='button' accessibilityLabel='Back to Picki' onPress={onChat} style={styles.headerAction}>
          <Icon name='back' size={24} color={colors.textStrong} />
        </MotionPressable>
        <Text accessibilityRole='header' style={[styles.title, { color: colors.textStrong }]}>My Tasks</Text>
        <MotionPressable accessibilityRole='button' accessibilityLabel='Updates' onPress={openUpdates} style={styles.headerAction}>
          <Icon name='updates' size={22} color={colors.textStrong} />
          {home.data?.notifications.some((notice) => !notice.read_at) && <View style={[styles.headerDot, { backgroundColor: colors.brand }]} />}
        </MotionPressable>
      </View>
      {error ? <LoadState error={error} retry={refreshAll} /> : null}
      {loading && !error && !visibleSections.length ? <LoadState error='' retry={refreshAll} /> : null}
      {visibleSections.map((section) => <TaskSection key={section.id} id={section.id} title={section.title} entries={groups[section.id]}
        collapsed={'collapsed' in section && section.collapsed}
        note={section.id === 'watching' && simulatedCount ? simulatedCount === groups.watching.length ? 'Simulated market' : 'Includes simulated prices' : undefined} />)}
      {canScheduleDigest && <MotionPressable accessibilityRole='button' accessibilityLabel='More task options' onPress={() => setOptions(true)} style={styles.more}>
        <Icon name='more' size={19} color={colors.textSecondary} />
      </MotionPressable>}
      <BrowseSheet visible={options} compact title='More task options' onClose={() => setOptions(false)}>
        <MotionPressable accessibilityRole='button' style={styles.more} onPress={() => {
          setOptions(false);
          router.push({ pathname: '/ai', params: { view: 'tasks', create: '1', kind: 'shopping_digest' } });
        }}><Text style={[styles.chipText, { color: colors.brandInk }]}>Set weekly digest</Text></MotionPressable>
      </BrowseSheet>
      {!loading && !visibleSections.length && <View style={styles.empty}>
        <View style={[styles.emptyIcon, { backgroundColor: colors.brandSoft }]}>
          <UiIcon name='checkmark-done-outline' size={28} color={colors.brandInk} />
        </View>
        <Text style={[styles.emptyTitle, { color: colors.textStrong }]}>Nothing on your list yet</Text>
        <MotionPressable accessibilityRole='button' onPress={onTools ?? onChat} style={[styles.emptyAction, { backgroundColor: colors.brand }]}>
          <Text style={[styles.chipText, { color: colors.brandContrast }]}>{onTools ? 'Explore tools' : 'Open Chat'}</Text>
        </MotionPressable>
      </View>}
    </View>
  </Page>;
}

function taskEntry(task: AgentTask, section: SectionId): Entry {
  return {
    id: `task-${task.id}`,
    at: task.last_run_at ?? task.updated_at,
    content: section === 'watching' ? <PriceWatchRow task={task} /> : <TaskListRow task={task} section={section} />,
  };
}

function TaskSection({ id, title, entries, collapsed, note }: { id: SectionId; title: string; entries: Entry[]; collapsed: boolean; note?: string }) {
  const { colors, reduceMotion } = useDesign();
  const [expanded, setExpanded] = useState(!collapsed);
  const [limit, setLimit] = useState(3);
  const module = sectionModules[id];
  return <Animated.View layout={reduceMotion ? undefined : rowLayout} style={styles.section}>
    <View style={styles.sectionHeading}>
      {collapsed ? <MotionPressable accessibilityRole='button' style={styles.collapseHeading} accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}>
        <Text style={[styles.sectionTitle, { color: colors.textStrong }]}>{title}</Text>
        <Text style={[styles.detail, { color: colors.textSecondary }]}>{entries.length}</Text>
        <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSecondary} />
      </MotionPressable> : <Text accessibilityRole='header' style={[styles.sectionTitle, { color: colors.textStrong }]}>{title}</Text>}
      {module && <MotionPressable style={styles.sectionLink} accessibilityRole='button' accessibilityLabel={`Open ${title}`}
        onPress={() => openModule(module)}>
        <Text style={[styles.chipText, { color: colors.brandInk }]}>View all</Text>
        <UiIcon name='chevron-forward' size={13} color={colors.brandInk} />
      </MotionPressable>}
    </View>
    {note && <Text style={[styles.sectionNote, { color: colors.textSecondary }]}>{note}</Text>}
    {expanded && entries.slice(0, limit).map((entry) => <Animated.View key={entry.id}
      entering={reduceMotion ? undefined : rowEnter} exiting={reduceMotion ? undefined : rowExit}
      layout={reduceMotion ? undefined : rowLayout}>{entry.content}</Animated.View>)}
    {expanded && entries.length > limit && <MotionPressable accessibilityRole='button' accessibilityLabel={`Show more ${title.toLowerCase()}`}
      onPress={() => setLimit((count) => count + 6)} style={styles.more}>
      <Text style={[styles.chipText, { color: colors.brandInk }]}>Show {Math.min(entries.length - limit, 6)} more</Text>
      <UiIcon name='chevron-down' size={15} color={colors.brandInk} />
    </MotionPressable>}
  </Animated.View>;
}

function TaskListRow({ task, section }: { task: AgentTask; section: SectionId }) {
  const { colors } = useDesign();
  const price = task.kind === 'price_tracking';
  const groupIds = task.product_ids ?? [];
  const comparingGroup = groupIds.length > 1;
  const thumbnail = task.product_id || !comparingGroup ? task : { ...task, product_id: groupIds[0] };
  const conditions = [task.target_price_minor != null ? `${agentMoney(task.target_price_minor, task.currency)} target` : '',
    task.threshold_percent != null ? `${task.threshold_percent}% drop` : ''].filter(Boolean).join(' · ');
  const watchDetail = [conditions, comparingGroup ? `${groupIds.length} products` : undefined].filter(Boolean).join(' · ');
  const when = section === 'reminders' ? task.next_run_at ?? task.due_at
    : section === 'completed' ? task.last_run_at ?? task.updated_at : null;
  const title = taskDisplayName(task);
  const repeat = reminderRepeat(task);
  return <OverviewRow title={title}
    onPress={() => openTask(task.id)} leading={thumbnail.product_id ? <TaskThumbnail task={thumbnail} /> : undefined} at={when}
    detail={price ? watchDetail : section === 'reminders' ? repeat : task.query || undefined}
    trailing={price && task.current_price_minor != null ? <View style={styles.quote}>
      <Text style={[styles.quotePrice, { color: colors.textStrong }]}>{agentMoney(task.current_price_minor, task.currency)}</Text>
    </View> : undefined}>
    {section === 'attention' && <Status kind={task.kind} status={task.status} waiting={isWaitingForPrice(task)} />}
  </OverviewRow>;
}

function PlanRow({ plan }: { plan: ShoppingPlanSummary }) {
  const { colors } = useDesign();
  const { agentApi } = usePickMate();
  const { data } = useWorkspaceData(useCallback(() => agentApi.shoppingPlan(plan.id), [agentApi, plan.id, plan.updated_at]));
  const candidates = [...new Set(data?.items.flatMap((item) => item.candidate_ids) ?? [])].slice(0, 2);
  const completion = plan.item_count ? plan.completed_count / plan.item_count : 0;
  const budget = plan.budget_minor == null ? null : agentMoney(plan.budget_minor, plan.currency);
  const detail = plan.item_count ? `${plan.completed_count} of ${plan.item_count} purchased` : 'Shopping list is empty';
  return <OverviewRow title={plan.name} icon='plan' leading={candidates.length ? <View style={styles.planImages}>
    {candidates.map((id, index) => <View key={id} style={index > 0 ? styles.planImageStack : undefined}><PurchaseThumbnail catalogId={id} size={32} /></View>)}
  </View> : undefined} detail={budget ? `${detail} · ${budget} budget` : detail}
    onPress={() => openPlan(plan.id)}>
    {plan.item_count > 0 && <View accessible accessibilityRole='progressbar' accessibilityValue={{ min: 0, now: plan.completed_count, max: plan.item_count }}
      style={[styles.progress, { backgroundColor: colors.surfaceMuted }]}>
      <View style={[styles.progressFill, { width: `${completion * 100}%`, backgroundColor: colors.brand }]} />
    </View>}
  </OverviewRow>;
}

function OverviewRow({ title, detail, icon, leading, trailing, at, onPress, children }: {
  title: string; detail?: string; icon?: IconName; leading?: ReactNode; trailing?: ReactNode; at?: string | null;
  onPress: () => void; children?: ReactNode;
}) {
  const { colors } = useDesign();
  return <MotionPressable accessibilityRole='button' onPress={onPress}
    style={({ pressed }) => [styles.row, { borderColor: colors.border, backgroundColor: pressed ? colors.surfaceMuted : 'transparent' }]}>
    {leading ?? (icon && <View style={[styles.rowIcon, { backgroundColor: colors.surfaceMuted }]}>
      <Icon name={icon} size={21} color={colors.textSecondary} />
    </View>)}
    <View style={styles.rowMain}>
      <Text numberOfLines={2} style={[styles.rowTitle, { color: colors.textStrong }]}>{title}</Text>
      {!!detail && <Text numberOfLines={2} style={[styles.detail, { color: colors.textSecondary }]}>{detail}</Text>}
      {children}
      {!!at && <Text style={[styles.detail, { color: colors.textSecondary }]}>{dateTime(at)}</Text>}
    </View>
    {trailing}
    <UiIcon name='chevron-forward' size={16} color={colors.textSoft} />
  </MotionPressable>;
}

function PriceWatchRow({ task }: { task: AgentTask }) {
  const { agentApi, getProduct } = usePickMate();
  const { colors } = useDesign();
  const [series, setSeries] = useState<PriceSeries>();
  const [match, setMatch] = useState(false);
  const lastRun = task.last_run_at;
  const id = task.id;
  useEffect(() => {
    let live = true;
    void agentApi.agentTask(id).then((detail) => {
      if (!live) return;
      const observed = observedPriceSeries(detail.task, detail.runs, detail.observations);
      const matching = observed.find((item) => item.points.at(-1)?.amount === detail.task.current_price_minor) ?? observed[0];
      setSeries(matching);
      const run = detail.runs.find((item) => Array.isArray(item.result?.triggered_product_ids));
      const reached = run?.result?.triggered_product_ids;
      setMatch(Array.isArray(reached) && reached.length > 0 && detail.task.threshold_percent != null);
    }).catch(() => { if (live) { setSeries(undefined); setMatch(false); } });
    return () => { live = false; };
  }, [agentApi, id, lastRun]);
  const reached = match || watchConditionReached(task);
  const grouped = (task.product_ids?.length ?? 0) > 1;
  const productId = series?.productId ?? task.product_id ?? task.product_ids?.[0];
  const product = productId ? getProduct(productId) : null;
  const name = product ? watchProductTitle(product) : taskDisplayName(task);
  const target = task.target_price_minor != null ? `Target ${agentMoney(task.target_price_minor, task.currency)}`
    : task.threshold_percent ? `Target ${task.threshold_percent}% drop` : null;
  return <MotionPressable accessibilityRole='button' accessibilityLabel={`View ${taskDisplayName(task)}`} onPress={() => openTask(task.id)}
    style={[styles.watchRow, { backgroundColor: reached ? colors.successSoft : colors.surfaceWarm }]}>
    <TaskThumbnail task={{ ...task, product_id: productId }} size={52} />
    <View style={styles.rowMain}>
      <Text numberOfLines={2} style={[styles.rowTitle, { color: colors.textStrong }]}>{name}</Text>
      <View style={styles.watchMeta}>
        {reached && <Text style={[styles.watchBadge, { color: colors.success }]}>Target reached</Text>}
        {grouped && <Text style={[styles.detail, { color: colors.textSecondary }]}>{task.product_ids?.length} products</Text>}
        {!reached && !grouped && target && <Text style={[styles.detail, { color: colors.textSecondary }]}>{target}</Text>}
      </View>
    </View>
    <View style={styles.quote}>
      <Text style={[styles.quotePrice, { color: colors.textStrong }]}>{agentMoney(task.current_price_minor, task.currency)}</Text>
      {(reached || grouped) && target && <Text style={[styles.watchTarget, { color: colors.textSecondary }]}>{target}</Text>}
      <WatchSparkline series={series} color={reached ? colors.success : colors.brand} />
    </View>
    <UiIcon name='chevron-forward' size={14} color={colors.textSoft} />
  </MotionPressable>;
}

function WatchSparkline({ series, color }: { series?: PriceSeries; color: string }) {
  const points = useMemo(() => sparklinePoints(series?.points.slice(-16) ?? [], 60, 17), [series]);
  if (points.length < 2) return null;
  return <View style={styles.sparkline} pointerEvents='none' accessible={false}>
    {points.map(({ x, y }, index) => {
      const previous = points[index - 1];
      if (!previous) return null;
      const dx = x - previous.x;
      const dy = y - previous.y;
      const length = Math.hypot(dx, dy);
      return <View key={index} style={[styles.segment, { backgroundColor: color, width: length,
        top: (previous.y + y) / 2, left: (previous.x + x - length) / 2, transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }] }]} />;
    })}
  </View>;
}

const styles = StyleSheet.create({
  content: { width: '100%', maxWidth: 700, alignSelf: 'center', gap: 11 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  headerAction: { alignItems: 'center', justifyContent: 'center', minWidth: 44, minHeight: 44 },
  title: { fontSize: 26, fontWeight: '800', letterSpacing: -0.75 },
  headerDot: { position: 'absolute', top: 10, right: 11, width: 7, height: 7, borderRadius: 4 },
  chipText: { fontSize: 13, fontWeight: '700' },
  section: { gap: 5 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 39, gap: 8 },
  collapseHeading: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  sectionLink: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 9 },
  sectionTitle: { fontSize: 19, fontWeight: '800', letterSpacing: -0.45, flexShrink: 1 },
  sectionNote: { fontSize: 11, lineHeight: 15, marginTop: -9, marginBottom: 3 },
  row: { flexDirection: 'row', minHeight: 62, alignItems: 'center', gap: 8, paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth },
  rowIcon: { height: 42, width: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  rowMain: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { fontSize: 15, fontWeight: '700', lineHeight: 20 },
  detail: { fontSize: 13, lineHeight: 17 },
  quote: { minWidth: 55, alignItems: 'flex-end', gap: 4 },
  quotePrice: { fontSize: 16, lineHeight: 20, fontVariant: ['tabular-nums'], fontWeight: '700' },
  watchRow: { minHeight: 74, paddingVertical: 8, paddingHorizontal: 9, borderRadius: 13, flexDirection: 'row', alignItems: 'center', gap: 9 },
  watchMeta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, rowGap: 2 },
  watchBadge: { fontSize: 11, lineHeight: 17, fontWeight: '700' },
  watchTarget: { fontSize: 10, lineHeight: 13, fontVariant: ['tabular-nums'] },
  more: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', minHeight: 44 },
  planImages: { flexDirection: 'row', alignItems: 'center', minWidth: 44 },
  planImageStack: { marginLeft: -9, marginTop: 7 },
  progress: { width: '66%', height: 4, borderRadius: 4, overflow: 'hidden', marginVertical: 3 },
  progressFill: { borderRadius: 4, height: '100%' },
  sparkline: { position: 'relative', width: 61, height: 19 },
  segment: { position: 'absolute', height: 1.6, borderRadius: 1 },
  empty: { alignItems: 'center', gap: 10, paddingVertical: 38, paddingHorizontal: 24 },
  emptyIcon: { width: 56, height: 56, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 17, fontWeight: '700', textAlign: 'center' },
  emptyAction: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center', borderRadius: 13, marginTop: 5 },
});
