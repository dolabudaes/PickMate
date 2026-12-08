import { Icon as UiIcon } from '../design/Icon';
import { router } from 'expo-router';
import { useCallback } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { MotionPressable } from '../design/Motion';
import type { AgentTask } from '../../lib/agentWorkspace';
import { ownedProductDate } from '../../lib/ownedProducts';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { PurchaseSummary } from './PurchaseSummary';
import { Action, dateTime, LoadState, useWorkspaceData, useWorkspaceStyles } from './Workspace';

export function ResearchComparisons({ all = false }: { all?: boolean } = {}) {
  const { agentApi, openComparison } = usePickMate();
  const { data, error, refresh } = useWorkspaceData(useCallback(() => agentApi.comparisons(), [agentApi]));
  const w = useWorkspaceStyles();
  return <View style={w.panel}>
    <Text accessibilityRole='header' style={w.section}>Saved comparisons</Text>
    <Action label='Compare products in Chat' icon='git-compare-outline'
      onPress={() => router.push({ pathname: '/ai', params: { view: 'chat' } })} />
    {(error || all && !data) && <LoadState error={error} retry={() => void refresh()} />}
    {all && data?.length === 0 && <Text style={w.caption}>No saved comparisons yet.</Text>}
    {(all ? data ?? [] : (data ?? []).slice(0, 4)).map((record) => <View key={record.id} style={w.block}>
      <Text numberOfLines={2} style={w.rowTitle}>{record.title}</Text>
      <View style={w.between}>
        <Text style={w.caption}>{dateTime(record.createdAt)}</Text>
        <Action label='View comparison' onPress={() => openComparison(record)} />
      </View>
    </View>)}
  </View>;
}

export function ProductCareRecords({ tasks = [], fromChat = false }: { tasks?: AgentTask[]; fromChat?: boolean } = {}) {
  const { agentApi } = usePickMate();
  const { colors } = useDesign();
  const { data, error, refresh } = useWorkspaceData(useCallback(() => agentApi.listOwnedProducts(), [agentApi]));
  const w = useWorkspaceStyles();
  const native = Platform.OS !== 'web';
  const fromCare = fromChat ? 'chat' : '1';
  return <View style={native ? w.block : w.panel}>
    <View style={w.between}>
      <Text accessibilityRole='header' style={w.section}>Purchases</Text>
      <MotionPressable accessibilityRole='button' accessibilityLabel='Open Purchases' style={styles.open}
        onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'owned', fromCare: native ? fromCare : undefined } })}>
        <Text style={{ color: colors.brandInk, fontWeight: '700', fontSize: 13 }}>View all</Text>
      </MotionPressable>
    </View>
    {error && <LoadState error={error} retry={() => void refresh()} />}
    {data?.length === 0 && <Text style={w.caption}>Record a purchase to follow its return and warranty dates.</Text>}
    {native && Boolean(data?.length) && <View style={[styles.history, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      {data?.slice(0, 4).map((purchase) => <MotionPressable key={purchase.id}
        style={[styles.preview, { borderColor: colors.border }]} accessibilityRole='button' accessibilityHint='Opens purchase details'
        onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'owned', purchase: purchase.id, fromCare } })}>
        <PurchaseSummary asset={purchase} tasks={tasks} />
        <UiIcon name='chevron-forward' size={15} color={colors.textSoft} />
      </MotionPressable>)}
    </View>}
    {!native && (data ?? []).slice(0, 4).map((purchase) => {
      const dates = [
        { label: 'Purchased', value: purchase.purchased_on, icon: 'bag-handle-outline' },
        { label: 'Return by', value: purchase.return_by, icon: 'arrow-undo-outline' },
        { label: 'Warranty until', value: purchase.warranty_until, icon: 'shield-checkmark-outline' },
      ] as const;
      return <MotionPressable key={purchase.id} style={[styles.timeline, { backgroundColor: colors.surfaceWarm }]}
        accessibilityRole='button' accessibilityLabel={`Open purchase ${purchase.name}`}
        onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'owned', purchase: purchase.id } })}>
        <View style={w.between}>
          <Text numberOfLines={2} style={[w.rowTitle, { flex: 1 }]}>{purchase.name}</Text>
          <UiIcon name='chevron-forward' size={15} color={colors.textSoft} />
        </View>
        {purchase.merchant && <Text style={w.caption}>{purchase.merchant}</Text>}
        {dates.filter((entry) => entry.value).map(({ label, value, icon }) => <View key={label} style={styles.event}>
          <UiIcon name={icon} color={colors.brandInk} size={15} />
          <Text style={w.caption}>{label}</Text>
          <Text style={[w.caption, { marginLeft: 'auto' }]}>{ownedProductDate(value!)?.toLocaleDateString('en-US', { dateStyle: 'medium' }) ?? value}</Text>
        </View>)}
      </MotionPressable>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  history: { borderRadius: 16, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  preview: { minHeight: 78, flexDirection: 'row', alignItems: 'center', gap: 11, padding: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  open: { minHeight: 44, justifyContent: 'center' },
  timeline: { borderRadius: 14, padding: 13, gap: 8 },
  event: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 25 },
});
