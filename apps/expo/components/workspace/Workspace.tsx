import { Icon as UiIcon, type IconName } from '../design/Icon';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppScreen } from '../AppScreen';
import { useResponsiveLayout } from '../responsive';
import { agentMoney, isWaitingForPrice, type AgentTask, type AgentTaskKind, type AgentTaskStatus } from '../../lib/agentWorkspace';
import { displayTitle } from '../../lib/format';
import { consumerTaskTitle } from '../../lib/taskTitles';
import { API_BASE_URL } from '../../services/api/client';
import { colors, useDesign, type DesignColors } from '../../theme';
import { MotionPressable, Reveal } from '../design/Motion';

function workspacePalette(theme: DesignColors) {
  return { ink: theme.textStrong, muted: theme.textSecondary, border: theme.border,
    paper: theme.background, green: theme.success, orange: theme.brand };
}
export const palette = workspacePalette(colors);
export function useWorkspacePalette() { return workspacePalette(useDesign().colors); }
export const taskKinds: Record<AgentTaskKind, string> = {
  price_tracking: 'Price tracking',
  price_comparison: 'Price comparison',
  cart_deals: 'Cart prices',
  stock_tracking: 'Stock tracking',
  alternative_search: 'Alternative search',
  alternative_monitoring: 'Watch alternatives',
  price_adjustment: 'Price adjustment watch',
  replenishment: 'Replenishment reminder',
  product_research: 'Product research',
  return_reminder: 'Return reminder',
  warranty_reminder: 'Warranty reminder',
  reminder: 'Shopping reminder',
  need_watch: 'Shopping goal watch',
  shopping_digest: 'Shopping digest',
};
export const taskIcons: Record<AgentTaskKind, IconName> = {
  price_tracking: 'trending-down-outline',
  price_comparison: 'git-compare-outline',
  cart_deals: 'pricetags-outline',
  stock_tracking: 'cube-outline',
  alternative_search: 'swap-horizontal-outline',
  alternative_monitoring: 'eye-outline',
  price_adjustment: 'receipt-outline',
  replenishment: 'repeat-outline',
  product_research: 'document-text-outline',
  return_reminder: 'return-up-back-outline',
  warranty_reminder: 'shield-checkmark-outline',
  reminder: 'alarm-outline',
  need_watch: 'radio-outline',
  shopping_digest: 'newspaper-outline',
};
export function dateTime(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    : '—';
}
export function messageFor(error: unknown) {
  return error instanceof Error ? error.message : 'The request failed. Please try again.';
}

// Reload on tab focus and while visible. Discard stale account, route or mutation responses.
export function useWorkspaceData<T>(read: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++version.current;
    try {
      const value = await read();
      if (sequence === version.current) {
        setData(value);
        setError('');
      }
    } catch (e) {
      if (sequence === version.current) setError(messageFor(e));
    }
  }, [read]);
  useFocusEffect(useCallback(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 30000);
    return () => {
      version.current++;
      clearInterval(timer);
    };
  }, [refresh]));
  return { data, error, refresh, setData };
}

export function Page({ children, footer, flushTop = false }: { children: React.ReactNode; footer?: React.ReactNode; flushTop?: boolean }) {
  const { isDesktop, isNarrowPhone } = useResponsiveLayout();
  const [visit, setVisit] = useState(0);
  useFocusEffect(useCallback(() => { setVisit((value) => value + 1); }, []));
  const w = useWorkspaceStyles();
  return (
    <AppScreen padded={false}>
      <ScrollView keyboardShouldPersistTaps='handled' automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'} contentContainerStyle={w.scroll}>
        <Reveal phase='page' playKey={visit} style={[w.page, { paddingHorizontal: isDesktop ? 42 : isNarrowPhone ? 18 : 25, paddingTop: isDesktop ? 38 : flushTop ? 7 : 24 },
          flushTop && !isDesktop && { gap: 16, paddingBottom: 30 }]}>
          {children}
        </Reveal>
      </ScrollView>
      {footer}
    </AppScreen>
  );
}

export function Action({ label, onPress, primary = false, disabled = false, icon }: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  icon?: IconName;
}) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const foreground = primary ? colors.brandContrast : colors.textStrong;
  return (
    <MotionPressable accessibilityRole='button' accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [w.action, primary && w.primary, (pressed || disabled) && { opacity: disabled ? 0.55 : 0.83 }]}>
      {icon && <UiIcon name={icon} size={17} color={foreground} />}
      <Text style={[w.actionLabel, { color: foreground }]}>{label}</Text>
    </MotionPressable>
  );
}

const monitoringKinds = new Set<AgentTaskKind>(['price_tracking', 'stock_tracking', 'alternative_monitoring', 'price_adjustment', 'need_watch']);

export function Status({ status, kind, waiting = false }: { status: AgentTaskStatus; kind?: AgentTaskKind; waiting?: boolean }) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const tone = { active: colors.brand, paused: colors.textSoft, completed: colors.success, failed: colors.danger, blocked: colors.warning }[status];
  const label = { active: waiting ? 'Checking price' : kind && monitoringKinds.has(kind) ? 'Monitoring' : 'Scheduled', paused: 'Paused',
    completed: 'Completed', failed: 'Failed', blocked: 'Needs attention' }[status];
  return <View style={w.status}>
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone }} />
    <Text style={{ fontSize: 13, fontWeight: '600', color: tone }}>{label}</Text>
  </View>;
}

export function TaskThumbnail({ task, size }: { task: AgentTask; size?: number }) {
  const { colors, reduceMotion } = useDesign();
  const w = useWorkspaceStyles();
  const [unavailable, setUnavailable] = useState<{ id: string; stage: 'primary' | 'fallback' }>();
  const productId = task.product_id;
  const previousFailure = unavailable?.id === productId ? unavailable?.stage : undefined;
  const gallery = productId ? `${API_BASE_URL}/media/product/${encodeURIComponent(productId)}` : '';
  return <View style={[w.iconTile, size != null && { width: size, height: size }]}>
    {productId && previousFailure !== 'fallback' ? (
      <Image source={{ uri: previousFailure ? gallery : `${gallery}/image/0?size=tile` }} style={[w.thumbnail, size != null && { width: size - 6, height: size - 6 }]}
        contentFit='contain' cachePolicy='memory-disk' transition={reduceMotion ? 0 : 130}
        onError={() => setUnavailable({ id: productId, stage: previousFailure ? 'fallback' : 'primary' })} />
    ) : <UiIcon name={taskIcons[task.kind]} size={21} color={colors.textSecondary} />}
  </View>;
}

export function taskDisplayName(task: AgentTask) {
  const title = consumerTaskTitle(task);
  if (['reminder', 'return_reminder', 'warranty_reminder', 'replenishment'].includes(task.kind)) return title;
  return task.product_name ? displayTitle({ name: task.product_name, brand: '', id: task.product_id || task.id }) : title;
}

export function TaskRow({ task, onPress, selected = false, compact = false }: {
  task: AgentTask; onPress: () => void; selected?: boolean; compact?: boolean;
}) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const current = task.current_price_minor;
  const start = task.starting_price_minor;
  const target = task.target_price_minor;
  const change = current != null && start != null ? current - start : null;
  const changeLabel = change === null ? null : change === 0 ? 'Unchanged since first check'
    : `${change < 0 ? 'Down' : 'Up'} ${agentMoney(Math.abs(change), task.currency)} since first check`;
  const product = taskDisplayName(task);
  const checked = task.last_run_at;
  const timestamp = ['blocked', 'failed'].includes(task.status) ? 'Last attempt' : 'Last checked';
  return <MotionPressable accessibilityRole='button' accessibilityLabel={`Open ${task.title}`} accessibilityState={{ selected }}
    onPress={onPress} style={({ pressed }) => [w.listRow,
      (selected || pressed) && { backgroundColor: selected ? colors.brandSoft : colors.surfaceMuted }]}>
    <TaskThumbnail task={task} />
    <View style={w.shrink}>
      <Text style={w.caption}>{taskKinds[task.kind]}{task.quote_mode === 'simulated' ? ' · Simulated market' : ''}</Text>
      <Text numberOfLines={2} style={w.rowTitle}>{product}</Text>
      {compact && current != null ? <Text style={w.caption}>{agentMoney(current, task.currency)} {task.quote_mode === 'simulated' ? 'simulated total' : 'last verified'}</Text> : null}
      {!compact && (current != null || target != null) ? (
        <Text style={w.caption}>{[current != null ? `${agentMoney(current, task.currency)} current` : null,
          target != null ? `${agentMoney(target, task.currency)} target` : null].filter(Boolean).join(' · ')}
          {changeLabel ? <Text style={change != null && change < 0 ? { color: colors.success } : undefined}> · {changeLabel}</Text> : null}
        </Text>
      ) : null}
      <View style={w.row}>
        <Status status={task.status} kind={task.kind} waiting={isWaitingForPrice(task)} />
        {checked ? <Text style={w.caption}>{timestamp} {dateTime(checked)}</Text>
          : task.status === 'active' && task.next_run_at ? <Text style={w.caption}>First check {dateTime(task.next_run_at)}</Text> : null}
      </View>
    </View>
    <UiIcon name='chevron-forward' size={16} color={colors.textSoft} />
  </MotionPressable>;
}

export function EmptyState({ title, message, action }: { title: string; message?: string; action?: React.ReactNode }) {
  const w = useWorkspaceStyles();
  return <View style={w.empty}><Text style={w.rowTitle}>{title}</Text>{message ? <Text style={w.body}>{message}</Text> : null}{action}</View>;
}

export function Skeleton({ label = 'Loading workspace' }: { label?: string }) {
  const { colors } = useDesign();
  return <View accessibilityLabel={label} accessibilityLiveRegion='polite' style={{ paddingVertical: 16, gap: 17 }}>
    {[0.72, 0.53, 0.84].map((fraction) => <View key={fraction} style={{ alignSelf: 'flex-start', height: 12,
      width: `${fraction * 100}%`, borderRadius: 6, backgroundColor: colors.surfaceMuted }} />)}
  </View>;
}

export function LoadState({ error, retry }: { error: string; retry: () => void }) {
  const w = useWorkspaceStyles();
  return error ? <View style={w.notice}>
    <Text accessibilityRole='alert' style={w.error}>{error}</Text>
    <Action label='Try again' onPress={retry} />
  </View> : <Skeleton />;
}

function makeWorkspaceStyles(theme: DesignColors) {
  return StyleSheet.create({
    scroll: { alignItems: 'center' },
    page: { width: '100%', maxWidth: 1320, paddingBottom: 56, gap: 28 },
    title: { fontSize: 39, fontWeight: '600', letterSpacing: -1.8, color: theme.textStrong },
    section: { fontSize: 22, letterSpacing: -0.55, fontWeight: '600', color: theme.textStrong },
    rowTitle: { fontSize: 16, fontWeight: '600', color: theme.textStrong, lineHeight: 22 },
    body: { fontSize: 16, lineHeight: 24, color: theme.textSecondary },
    caption: { fontSize: 13, lineHeight: 19, color: theme.textSecondary },
    eyebrow: { fontSize: 12, lineHeight: 18, letterSpacing: 1.35, fontWeight: '700', color: theme.textSecondary },
    row: { flexDirection: 'row', alignItems: 'center', gap: 9, flexWrap: 'wrap' },
    between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
    shrink: { flex: 1, minWidth: 0, gap: 4 }, block: { gap: 13 },
    line: { height: StyleSheet.hairlineWidth, backgroundColor: theme.border },
    panel: { backgroundColor: theme.surface, padding: 20, gap: 15, borderRadius: 14, borderWidth: 1, borderColor: theme.border },
    listRow: { paddingVertical: 13, paddingHorizontal: 6, borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 64 },
    iconTile: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 10,
      backgroundColor: theme.surfaceMuted, overflow: 'hidden' },
    thumbnail: { width: '100%', height: '100%', backgroundColor: '#F8F6F2' },
    status: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
    action: { alignSelf: 'flex-start', minHeight: 44, paddingVertical: 9, paddingHorizontal: 14, borderRadius: 10,
      borderWidth: 1, borderColor: theme.borderStrong, backgroundColor: theme.surface, flexDirection: 'row',
      alignItems: 'center', justifyContent: 'center', gap: 7 },
    primary: { backgroundColor: theme.brand, borderColor: theme.brand },
    actionLabel: { fontSize: 14, fontWeight: '600', color: theme.textStrong },
    input: { backgroundColor: theme.surfaceRaised, borderWidth: 1, borderColor: theme.borderStrong, borderRadius: 10,
      paddingVertical: 11, paddingHorizontal: 13, minHeight: 44, fontSize: 16, color: theme.textStrong },
    error: { fontSize: 14, lineHeight: 22, color: theme.danger },
    notice: { gap: 10 }, empty: { paddingVertical: 14, gap: 9 },
  });
}
export const w = makeWorkspaceStyles(colors);
export function useWorkspaceStyles() {
  const { colors } = useDesign();
  return useMemo(() => makeWorkspaceStyles(colors), [colors]);
}
