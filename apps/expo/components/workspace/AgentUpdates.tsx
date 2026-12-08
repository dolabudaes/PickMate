import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import type { AgentNotification } from '../../lib/agentWorkspace';
import { groupUpdates } from '../../lib/consumerUpdates';
import { ownedProductDate } from '../../lib/ownedProducts';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { Icon } from '../design/Icon';
import { MotionPressable, motion } from '../design/Motion';
import { PurchaseThumbnail } from './PurchaseSummary';
import { Action, EmptyState, LoadState, messageFor, Page, useWorkspaceData, useWorkspaceStyles } from './Workspace';

const headlineTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const headlineDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const rowLayout = LinearTransition.duration(motion.component);

export function AgentUpdates() {
  const { agentApi } = usePickMate();
  const { fromTasks } = useLocalSearchParams<{ fromTasks?: string }>();
  const { colors, reduceMotion } = useDesign();
  const w = useWorkspaceStyles();
  const [savingAll, setSavingAll] = useState(false);
  const [showRestocks, setShowRestocks] = useState(false);
  const [noticeError, setNoticeError] = useState('');
  const { data, error, refresh, setData } = useWorkspaceData(useCallback(() => agentApi.agentHome(), [agentApi]));
  const suggestions = useWorkspaceData(useCallback(() => agentApi.shoppingSuggestions(), [agentApi]));
  const groups = useMemo(() => groupUpdates(data?.notifications ?? [], data?.tasks ?? []), [data]);
  const allUnread = groups.flatMap((group) => group.items.flatMap(({ unread }) => unread));

  async function markRead(notices: AgentNotification[]) {
    if (!notices.length) return;
    setNoticeError('');
    const results = await Promise.allSettled(notices.map((notice) => agentApi.readAgentNotification(notice.id)));
    const readAt = new Date().toISOString();
    const ids = new Set(notices.filter((_, index) => results[index].status === 'fulfilled').map(({ id }) => id));
    setData((current) => current && { ...current, notifications: current.notifications.map((item) =>
      !item.read_at && ids.has(item.id) ? { ...item, read_at: readAt } : item) });
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) setNoticeError(messageFor(failed.reason));
  }

  async function markAllRead() {
    if (savingAll || !allUnread.length) return;
    setSavingAll(true);
    try { await markRead(allUnread); }
    finally { setSavingAll(false); }
  }

  function goBack() {
    if (fromTasks === '1') router.replace({ pathname: '/ai', params: { view: 'tasks' } });
    else if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  return <Page flushTop>
    <View style={styles.topbar}>
      <MotionPressable accessibilityRole='button' accessibilityLabel='Back' onPress={goBack} style={styles.back}>
        <Icon name='chevron-back' size={23} color={colors.textStrong} />
      </MotionPressable>
      <Text accessibilityRole='header' style={[styles.title, { color: colors.textStrong }]}>Updates</Text>
      {Boolean(allUnread.length) && <MotionPressable accessibilityRole='button' disabled={savingAll} onPress={() => void markAllRead()} style={styles.markAll}>
        <Text style={[styles.link, { color: colors.brandInk }]}>{savingAll ? 'Marking…' : 'Mark all read'}</Text>
      </MotionPressable>}
    </View>
    {(!data || error) && <LoadState error={error} retry={() => void refresh()} />}
    {noticeError && <Text accessibilityRole='alert' style={w.error}>{noticeError}</Text>}
    {data && !groups.length && <EmptyState title='You’re up to date' />}
    {groups.map(({ title, items }) => <View key={title} style={styles.group}>
      <Text accessibilityRole='header' style={[styles.groupLabel, { color: colors.textSecondary }]}>{title}</Text>
      {items.map(({ notice, unread, presentation }) => {
        const hasUnread = unread.length > 0;
        const timestamp = new Date(notice.created_at);
        const time = Number.isNaN(+timestamp) ? '' : (title === 'Earlier' ? headlineDate : headlineTime).format(timestamp);
        return <Animated.View key={notice.id} layout={reduceMotion ? undefined : rowLayout}>
          <MotionPressable accessibilityRole='button'
            accessibilityLabel={[presentation.title, presentation.body, presentation.simulated ? 'Simulated market' : '', time, hasUnread ? 'Unread' : ''].filter(Boolean).join(', ')}
            accessibilityHint='Opens update details' style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
            onPress={() => {
              void markRead(unread);
              router.push({ pathname: '/ai', params: { view: 'tasks', taskId: notice.task_id, fromUpdates: '1', fromTasks } });
            }}>
            <View style={styles.leading} importantForAccessibility='no-hide-descendants' accessibilityElementsHidden>
              {presentation.productId ? <PurchaseThumbnail catalogId={presentation.productId} size={48} />
                : <View style={[styles.iconTile, { backgroundColor: presentation.icon === 'trend' || presentation.icon === 'deal' ? colors.successSoft : colors.brandSoft }]}>
                  <Icon name={presentation.icon} size={23} color={presentation.icon === 'trend' || presentation.icon === 'deal' ? colors.success : colors.brandInk} />
                </View>}
            </View>
            <View style={styles.copy}>
              <Text numberOfLines={1} style={[styles.itemTitle, { color: colors.textStrong }]}>{presentation.title}</Text>
              {presentation.body ? <Text numberOfLines={2} style={[styles.body, { color: colors.textSecondary }]}>{presentation.body}</Text> : null}
              {presentation.simulated && <Text style={[styles.source, { color: colors.textSecondary }]}>Simulated market</Text>}
            </View>
            <View style={styles.trailing}>
              <Text style={[styles.timestamp, { color: colors.textSecondary }]}>{time}</Text>
              {hasUnread && <View style={[styles.dot, { backgroundColor: colors.brand }]} />}
            </View>
          </MotionPressable>
        </Animated.View>;
      })}
    </View>)}
    {Boolean(suggestions.data?.length) && <View style={w.block}>
      <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: showRestocks }} style={styles.markAll}
        onPress={() => setShowRestocks((visible) => !visible)}>
        <Text style={[styles.link, { color: colors.brandInk }]}>Possible restocks</Text>
      </MotionPressable>
      {showRestocks && suggestions.data?.map((item) => <View key={item.id} style={w.block}>
        <Text style={w.rowTitle}>{item.product_name}</Text>
        <Text style={w.body}>Estimated refill {ownedProductDate(item.estimated_due_on)?.toLocaleDateString('en-US') ?? item.estimated_due_on}</Text>
        <View style={w.row}>
          <Action label='Set a reminder' onPress={() => router.push({ pathname: '/my-stuff', params: {
            replenishAsset: item.asset_id, cadence: String(item.interval_days), estimatedDue: item.estimated_due_on,
          } })} />
          <Action label='Dismiss' onPress={() => void agentApi.dismissShoppingSuggestion(item.id)
            .then(suggestions.refresh).catch((failure: unknown) => setNoticeError(messageFor(failure)))} />
        </View>
      </View>)}
    </View>}
  </Page>;
}

const styles = StyleSheet.create({
  topbar: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  back: { height: 44, width: 36, marginLeft: -7, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 28, lineHeight: 35, fontWeight: '800', letterSpacing: -0.6 },
  markAll: { minHeight: 44, justifyContent: 'center' },
  link: { fontSize: 13, fontWeight: '700' },
  group: { gap: 3 },
  groupLabel: { fontSize: 12, lineHeight: 17, fontWeight: '700', marginBottom: 2 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 10, minHeight: 67, borderRadius: 11 },
  leading: { width: 48, height: 48 },
  iconTile: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  itemTitle: { fontSize: 15, lineHeight: 19, fontWeight: '700' },
  body: { fontSize: 13, lineHeight: 17 },
  source: { fontSize: 11, lineHeight: 15, fontWeight: '500' },
  trailing: { minWidth: 51, alignItems: 'flex-end', gap: 8, paddingTop: 1 },
  timestamp: { fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'] },
  dot: { width: 7, height: 7, borderRadius: 4, marginRight: 1 },
});
