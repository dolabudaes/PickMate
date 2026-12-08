import { Icon as UiIcon } from './design/Icon';
import { useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { agentMoney, marketSourceIsSimulated, reminderRepeat, type AgentTask } from '../lib/agentWorkspace';
import { taskReceiptCaption } from '../lib/pickiTalk';
import { usePickMate } from '../store/PickMateStore';
import { useDesign } from '../theme';
import type { Product } from '../types';
import { consumerTaskTitle } from '../lib/taskTitles';
import { MotionPressable, Reveal } from './design/Motion';
import { ProductVisual } from './ProductVisual';
import { useWorkspaceData } from './workspace/Workspace';

const reminderKinds: AgentTask['kind'][] = ['reminder', 'return_reminder', 'warranty_reminder', 'replenishment'];

const newTaskTitles: Partial<Record<AgentTask['kind'], string>> = {
  price_tracking: 'Price Watch',
  price_comparison: 'Find Deals',
  cart_deals: 'Find Deals',
  product_research: 'Shopping Research',
  need_watch: 'Smart Watch',
};

const taskStatus: Record<AgentTask['status'], string> = {
  active: 'Active', paused: 'Paused', completed: 'Completed', blocked: 'Needs attention', failed: 'Failed',
};

function reminderTime(task: AgentTask): string {
  const at = task.snoozed_until || task.next_run_at || task.due_at;
  if (!at || !Number.isFinite(Date.parse(at))) return '';
  const options: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  const date = new Date(at);
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: task.timezone || undefined }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', options).format(date);
  }
}

export function PickiTaskResults({ tasks, created, getProduct, onOpen }: {
  tasks: AgentTask[]; created: boolean; getProduct: (id: string) => Product | undefined; onOpen: (id: string) => void;
}) {
  const { colors } = useDesign();
  if (!tasks.length) return null;
  return <Reveal style={[styles.result, { backgroundColor: colors.surfaceMuted }]}>
    {tasks.map((task, index) => {
      const reminder = reminderKinds.includes(task.kind);
      const displayTitle = consumerTaskTitle(task);
      const receiptTitle = reminder ? displayTitle : newTaskTitles[task.kind] || displayTitle;
      const title = created && task.status === 'active' ? receiptTitle : displayTitle;
      const caption = reminder
        ? [reminderTime(task), reminderRepeat(task)].filter(Boolean).join(' · ')
        : taskReceiptCaption(task);
      const product = task.product_id ? getProduct(task.product_id) : undefined;
      const detail = [caption, (task.status !== 'active' || !caption) && taskStatus[task.status]].filter(Boolean).join(' · ');
      const link = reminder && index > 0 ? 'View reminder' : 'View task';
      return <View key={task.id} style={[styles.task, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
        <MotionPressable accessibilityRole='link' accessibilityLabel={`${link}, ${title}, ${detail}`}
          onPress={() => onOpen(task.id)} style={styles.press}>
          {product ? <View style={[styles.icon, { backgroundColor: colors.surfaceRaised }]}><ProductVisual product={product} size={39} compact /></View> : null}
          <View style={styles.copy}>
            <Text style={[styles.title, { color: colors.textStrong }]} numberOfLines={2}>{title}</Text>
            <Text style={[styles.caption, { color: colors.textSecondary }]} numberOfLines={2}>{detail}</Text>
          </View>
          <View style={styles.link}>
            <UiIcon name='chevron-forward' size={17} color={colors.textSecondary} />
          </View>
        </MotionPressable>
        {(task.kind === 'cart_deals' || (task.status === 'completed' && task.last_run_at && ['product_research', 'price_comparison', 'alternative_search'].includes(task.kind)))
          && <CompletedResult task={task} />}
      </View>;
    })}
  </Reveal>;
}

function CompletedResult({ task }: { task: AgentTask }) {
  const { agentApi } = usePickMate();
  const { colors } = useDesign();
  const { data } = useWorkspaceData(useCallback(() => agentApi.agentTask(task.id), [agentApi, task.id]));
  const run = data?.runs.find((entry) => entry.status === 'succeeded' && entry.result);
  if (!run?.result) return null;
  const result = run.result;
  if (task.kind === 'cart_deals') {
    const plan = result.cart_plan;
    if (!plan || typeof plan !== 'object' || !('source' in plan) || plan.source !== 'simulated_market') return null;
    const savings = 'potential_savings_minor' in plan ? plan.potential_savings_minor : undefined;
    const summary = typeof savings === 'number' && savings > 0 ? `${agentMoney(savings, task.currency)} potential savings`
      : typeof savings === 'number' ? 'No lower total found' : 'Some prices were unavailable';
    return <View style={styles.resultPreview}>
      <Text style={[styles.caption, { color: colors.textStrong }]}>{summary} · Simulated market</Text>
    </View>;
  }
  if (task.kind === 'product_research' && typeof result.review_count === 'number') {
    const concern = Array.isArray(result.negative_themes) ? result.negative_themes.find((entry) => typeof entry?.label === 'string')?.label : null;
    return <Text numberOfLines={2} style={[styles.caption, styles.resultPreview, { color: colors.textSecondary }]}>
      {[`${result.review_count} archived reviews`, concern].filter(Boolean).join(' · ')}
    </Text>;
  }
  const merchant = typeof result.best_merchant === 'string' ? result.best_merchant : undefined;
  const simulated = task.quote_mode === 'simulated' || marketSourceIsSimulated(run.source) || marketSourceIsSimulated(result.source);
  const quote = merchant && typeof result.total_minor === 'number'
    ? [simulated && 'Simulated market', merchant, agentMoney(result.total_minor, task.currency)].filter(Boolean).join(' · ') : '';
  return <View style={styles.resultPreview}>
    {!quote && run.message && <Text numberOfLines={2} style={[styles.caption, { color: colors.textSecondary }]}>{run.message}</Text>}
    {!!quote && <Text style={[styles.caption, { color: colors.textStrong }]}>{quote}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  result: { borderRadius: 14, paddingHorizontal: 13 },
  task: { paddingVertical: 1 },
  press: { minHeight: 58, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: { width: 39, height: 39, borderRadius: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  title: { fontSize: 15, lineHeight: 19, fontWeight: '700' },
  caption: { fontSize: 12, lineHeight: 16 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  resultPreview: { gap: 3, paddingHorizontal: 6, paddingBottom: 10 },
});
