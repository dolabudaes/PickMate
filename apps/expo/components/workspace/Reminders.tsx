import { useCallback, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { LinearTransition } from 'react-native-reanimated';

import { reminderRepeat, type AgentTask } from '../../lib/agentWorkspace';
import { taskCatalogId } from '../../lib/myStuff';
import type { OwnedProduct } from '../../lib/ownedProducts';
import { consumerTaskTitle } from '../../lib/taskTitles';
import { usePickMate } from '../../store/PickMateStore';
import { radius, useDesign } from '../../theme';
import { OwnedButton, OwnedDialog } from '../OwnedProductEditor';
import { Icon } from '../design/Icon';
import { acknowledgeAction, MotionPressable, motion } from '../design/Motion';
import { PurchaseThumbnail } from './PurchaseSummary';
import { messageFor, TaskThumbnail, useWorkspaceData } from './Workspace';

type ReminderAction = 'complete' | 'snooze' | 'delete' | 'edit' | 'cancel';
const actions = {
  complete: { label: 'Complete', icon: 'checkmark-outline' },
  snooze: { label: 'Snooze', icon: 'time-outline' },
  edit: { label: 'Edit', icon: 'pencil-outline' },
  cancel: { label: 'Cancel reminder', icon: 'close-circle-outline' },
  delete: { label: 'Delete', icon: 'trash-outline' },
} as const;
const sectionTransition = LinearTransition.duration(motion.component);
const nextDate = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const tileMonth = new Intl.DateTimeFormat('en-US', { month: 'short' });
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

function scheduleStamp(task: AgentTask) {
  return Date.parse(task.next_run_at ?? task.due_at ?? '');
}

function bySchedule(a: AgentTask, b: AgentTask) {
  const left = scheduleStamp(a);
  const right = scheduleStamp(b);
  if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
  return Number.isFinite(right) ? left - right : -1;
}

function reminderDates(tasks: AgentTask[]) {
  const groups = new Map<string, AgentTask[]>();
  for (const task of tasks) {
    const stamp = scheduleStamp(task);
    const label = Number.isFinite(stamp) ? nextDate.format(stamp) : 'No date';
    const group = groups.get(label);
    if (group) group.push(task);
    else groups.set(label, [task]);
  }
  return [...groups];
}

export function Reminders({ tasks, onOpen, onEdit, onChange, onRemove }: {
  tasks: AgentTask[];
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  onChange: (task: AgentTask) => void;
  onRemove: (id: string) => void;
}) {
  const { colors, reduceMotion } = useDesign();
  const { agentApi } = usePickMate();
  const needsAssets = tasks.some((task) => task.asset_id && !taskCatalogId(task));
  const { data: purchases } = useWorkspaceData(useCallback(
    () => needsAssets ? agentApi.listOwnedProducts() : Promise.resolve([]),
    [agentApi, needsAssets],
  ));
  const [showCompleted, setShowCompleted] = useState(false);
  const [dialog, setDialog] = useState<{ task: AgentTask; mode: 'actions' | 'delete' | 'cancel' } | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const openedSwipe = useRef<SwipeableMethods | null>(null);
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const tomorrow = new Date(dayStart);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const completed = tasks.filter((task) => task.status === 'completed').sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const active = tasks.filter((task) => task.status === 'active').sort(bySchedule);
  const attention = tasks.filter((task) => task.status === 'blocked' || task.status === 'failed').sort(bySchedule);
  const paused = tasks.filter((task) => task.status === 'paused').sort(bySchedule);
  const overdue = active.filter((task) => scheduleStamp(task) < +dayStart);
  const today = active.filter((task) => scheduleStamp(task) >= +dayStart && scheduleStamp(task) < +tomorrow);
  const upcoming = active.filter((task) => !(scheduleStamp(task) < +tomorrow));
  const sections = [
    { title: 'Overdue', rows: overdue },
    { title: 'Today', rows: today, empty: 'Nothing due today' },
    { title: 'Upcoming', rows: upcoming, empty: 'No upcoming reminders' },
    { title: 'Needs attention', rows: attention },
    { title: 'Paused', rows: paused },
  ];

  function closeSwipe(except?: SwipeableMethods) {
    if (openedSwipe.current !== except) openedSwipe.current?.close();
    openedSwipe.current = except ?? null;
  }

  async function mutate(task: AgentTask, action: Exclude<ReminderAction, 'edit'>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      if (action === 'delete') {
        await agentApi.deleteAgentTask(task.id);
        onRemove(task.id);
        setFeedback({ text: 'Reminder deleted.' });
      } else if (action === 'complete' || action === 'cancel') {
        onChange(await agentApi.updateAgentTask(task.id, { status: 'completed' }));
        setFeedback({ text: action === 'cancel' ? 'Reminder canceled.' : 'Reminder completed.' });
      } else {
        const scheduled = scheduleStamp(task);
        const next = Math.max(Date.now(), Number.isFinite(scheduled) ? scheduled : 0) + 3_600_000;
        onChange(await agentApi.updateAgentTask(task.id, { snoozed_until: new Date(next).toISOString() }));
        setFeedback({ text: 'Reminder moved one hour later.' });
      }
      acknowledgeAction();
      setDialog(null);
    } catch (failure) {
      setFeedback({ text: messageFor(failure), error: true });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function choose(task: AgentTask, action: ReminderAction) {
    closeSwipe();
    setFeedback(null);
    if (action === 'edit') {
      setDialog(null);
      onEdit(task.id);
    } else if (action === 'delete' || action === 'cancel') setDialog({ task, mode: action });
    else {
      setDialog(null);
      void mutate(task, action);
    }
  }

  function row(task: AgentTask, showDate = false, showTile = false) {
    return <ReminderRow key={task.id} task={task} showDate={showDate} showTile={showTile} busy={busy}
      purchase={purchases?.find((asset) => asset.id === task.asset_id)}
      onOpen={() => { closeSwipe(); onOpen(task.id); }}
      onOptions={() => { closeSwipe(); setFeedback(null); setDialog({ task, mode: 'actions' }); }}
      onRevealed={closeSwipe} onAction={(action) => choose(task, action)} />;
  }

  return <View style={styles.list}>
    {feedback && !(feedback.error && dialog?.mode !== 'actions' && dialog) && <Text accessibilityLiveRegion="polite"
      style={[styles.feedback, { color: feedback.error ? colors.danger : colors.success }]}>{feedback.text}</Text>}
    {sections.filter(({ rows, empty }) => rows.length || empty).map(({ title, rows, empty }) => (
      <Animated.View key={title} layout={reduceMotion ? undefined : sectionTransition} style={styles.section}>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.textStrong }]}>{title}</Text>
        {rows.length ? (title === 'Today' ? <View style={styles.rows}>
          {rows.map((task, index) => row(task, false, index === 0))}
        </View> : reminderDates(rows).map(([date, daily]) => <View style={styles.rows} key={date}>
          <Text accessibilityRole='header' style={[styles.dayHeading, { color: colors.textSecondary }]}>{date}</Text>
          {daily.map((task, index) => row(task, false, index === 0))}
        </View>)) : <Text style={[styles.empty, { color: colors.textSecondary }]}>{empty}</Text>}
      </Animated.View>
    ))}
    {completed.length > 0 && <Animated.View layout={reduceMotion ? undefined : sectionTransition} style={styles.section}>
      <MotionPressable accessibilityRole="button" accessibilityState={{ expanded: showCompleted }} onPress={() => setShowCompleted((open) => !open)}
        style={[styles.completed, { borderColor: colors.border }]}>
        <Text style={[styles.completedLabel, { color: colors.textPrimary }]}>Completed</Text>
        <Text style={[styles.detail, { color: colors.textSecondary }]}>{completed.length}</Text>
        <Icon name={showCompleted ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSoft} />
      </MotionPressable>
      {showCompleted && <View style={[styles.rows, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        {completed.map((task) => row(task, true))}
      </View>}
    </Animated.View>}
    {dialog && <OwnedDialog title={dialog.mode === 'delete' ? 'Delete reminder?' : dialog.mode === 'cancel' ? 'Cancel reminder?' : 'Reminder actions'} busy={busy}
      onClose={() => { setFeedback(null); setDialog(null); }}>
      <Text style={[styles.title, { color: colors.textStrong }]}>{consumerTaskTitle(dialog.task)}</Text>
      {dialog.mode === 'actions' ? <View>
        {availableActions(dialog.task).map((action) => <MotionPressable key={action} accessibilityRole="button"
          style={styles.option} onPress={() => choose(dialog.task, action)}>
          <Icon name={actions[action].icon} size={19} color={action === 'delete' ? colors.danger : colors.brandInk} />
          <Text style={[styles.optionLabel, { color: action === 'delete' ? colors.danger : colors.textPrimary }]}>
            {action === 'snooze' ? 'Snooze for 1 hour' : actions[action].label}
          </Text>
        </MotionPressable>)}
      </View> : <>
        <Text style={[styles.detail, { color: colors.textSecondary }]}>
          {dialog.mode === 'delete' ? 'This will remove the reminder and its history.' : 'Future alerts for this reminder will stop.'}
        </Text>
        {feedback?.error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{feedback.text}</Text>}
        <View style={styles.dialogActions}>
          <OwnedButton label="Keep reminder" disabled={busy} onPress={() => { setFeedback(null); setDialog(null); }} />
          <OwnedButton label={dialog.mode === 'delete' ? 'Delete reminder' : 'Cancel reminder'} danger disabled={busy}
            onPress={() => void mutate(dialog.task, dialog.mode === 'delete' ? 'delete' : 'cancel')} />
        </View>
      </>}
    </OwnedDialog>}
  </View>;
}

function availableActions(task: AgentTask): ReminderAction[] {
  if (task.status === 'completed') return ['delete'];
  return ['edit', 'complete', ...(task.status === 'active' ? ['snooze'] as const : []), 'cancel', 'delete'];
}

function ReminderRow({ task, purchase, showDate, showTile, busy, onOpen, onOptions, onRevealed, onAction }: {
  task: AgentTask;
  purchase?: OwnedProduct;
  showDate: boolean;
  showTile: boolean;
  busy: boolean;
  onOpen: () => void;
  onOptions: () => void;
  onRevealed: (row: SwipeableMethods) => void;
  onAction: (action: ReminderAction) => void;
}) {
  const { colors } = useDesign();
  const swipeable = useRef<SwipeableMethods>(null);
  const [revealed, setRevealed] = useState<'left' | 'right' | null>(null);
  const stamp = scheduleStamp(task);
  const due = Number.isFinite(stamp) ? new Date(stamp) : null;
  const completed = task.status === 'completed';
  const available = availableActions(task);
  const when = due ? `${showDate ? `${nextDate.format(due)} · ` : ''}${clock.format(due)}` : completed ? null : 'Date not set';
  const title = consumerTaskTitle(task);
  const repeat = reminderRepeat(task);
  const linkedProductId = taskCatalogId(task) ?? purchase?.catalog_product_id;

  function renderActions(side: 'left' | 'right', displayed: ReminderAction[]) {
    return <View accessibilityElementsHidden={revealed !== side}
      importantForAccessibility={revealed === side ? 'auto' : 'no-hide-descendants'} style={styles.swipeActions}>
      {displayed.map((action) => {
        const ink = action === 'complete' ? colors.success : action === 'delete' ? colors.danger : colors.brandInk;
        const background = action === 'complete' ? colors.successSoft : action === 'delete' ? colors.dangerSoft : colors.brandSoft;
        return <MotionPressable key={action} accessibilityRole="button" accessibilityLabel={actions[action].label}
          disabled={busy} onPress={() => { swipeable.current?.close(); onAction(action); }}
          style={[styles.swipeButton, { backgroundColor: background }]}>
          <Icon name={actions[action].icon} size={20} color={ink} />
          <Text style={[styles.swipeLabel, { color: ink }]}>{actions[action].label}</Text>
        </MotionPressable>;
      })}
    </View>;
  }

  const content = <View style={[styles.row, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <MotionPressable accessibilityRole="button" accessibilityLabel={[title, when, repeat].filter(Boolean).join(', ')}
      accessibilityActions={available.map((action) => ({ name: action, label: actions[action].label }))}
      onAccessibilityAction={({ nativeEvent }) => {
        const action = nativeEvent.actionName as ReminderAction;
        if (!busy && available.includes(action)) onAction(action);
      }}
      onPress={onOpen} style={styles.rowBody}>
      {purchase?.image_url ? <PurchaseThumbnail catalogId={purchase.catalog_product_id} imageUrl={purchase.image_url} size={38} />
        : linkedProductId ? <TaskThumbnail task={{ ...task, product_id: linkedProductId }} size={38} />
          : <View style={[styles.dateTile, showTile && due && { backgroundColor: colors.surfaceMuted }]} accessibilityElementsHidden importantForAccessibility='no-hide-descendants'>
            {showTile && due && <>
              <Text style={[styles.tileMonth, { color: colors.brandInk }]}>{tileMonth.format(due)}</Text>
              <Text style={[styles.tileDay, { color: colors.textStrong }]}>{due.getDate()}</Text>
            </>}
          </View>}
      <View style={styles.copy}>
        <Text style={[styles.title, { color: colors.textStrong }]} numberOfLines={1}>{title}</Text>
        {(when || repeat) && <View style={styles.meta}>
          {when && <Text style={[styles.detail, { color: colors.textSecondary }]}>{when}</Text>}
          {repeat && <View style={styles.repeat}>
            <Icon name="repeat-outline" size={14} color={colors.textSecondary} />
            <Text style={[styles.detail, { color: colors.textSecondary }]}>{repeat}</Text>
          </View>}
        </View>}
      </View>
    </MotionPressable>
    <MotionPressable accessibilityRole="button" accessibilityLabel={`Actions for ${title}`} disabled={busy}
      onPress={onOptions} style={styles.more}>
      <Icon name="more" size={17} color={colors.textSecondary} />
    </MotionPressable>
  </View>;

  if (Platform.OS === 'web') return content;
  return <ReanimatedSwipeable ref={swipeable} enabled={!busy} friction={1.5} rightThreshold={36} leftThreshold={32}
    overshootLeft={false} overshootRight={false} enableTrackpadTwoFingerGesture
    onSwipeableOpenStartDrag={() => { if (swipeable.current) onRevealed(swipeable.current); }}
    onSwipeableOpen={(direction) => setRevealed(direction)}
    onSwipeableClose={() => setRevealed(null)}
    renderLeftActions={completed ? undefined : () => renderActions('left', ['complete'])}
    renderRightActions={() => renderActions('right', available.filter((action) => action === 'snooze' || action === 'delete'))}>
    {content}
  </ReanimatedSwipeable>;
}

const styles = StyleSheet.create({
  list: { gap: 17 },
  section: { gap: 6 },
  heading: { fontSize: 19, fontWeight: '800', letterSpacing: -0.45, lineHeight: 25 },
  rows: { borderRadius: radius.lg, overflow: 'hidden' },
  dayHeading: { paddingHorizontal: 9, paddingTop: 7, fontSize: 12, lineHeight: 17, fontWeight: '600' },
  dateTile: { height: 38, width: 38, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  tileMonth: { fontSize: 9, fontWeight: '700', lineHeight: 11, textTransform: 'uppercase' },
  tileDay: { fontSize: 18, fontWeight: '700', lineHeight: 20, fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  rowBody: { flex: 1, minWidth: 0, minHeight: 60, paddingLeft: 11, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 15, lineHeight: 19, fontWeight: '700' },
  detail: { fontSize: 12, lineHeight: 17 },
  empty: { fontSize: 13, lineHeight: 19, paddingBottom: 4 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  repeat: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  completed: { minHeight: 45, flexDirection: 'row', alignItems: 'center', gap: 9, borderTopWidth: StyleSheet.hairlineWidth },
  completedLabel: { flex: 1, fontWeight: '700', fontSize: 15 },
  swipeActions: { flexDirection: 'row' },
  swipeButton: { width: 69, justifyContent: 'center', alignItems: 'center', gap: 3 },
  swipeLabel: { fontSize: 10, fontWeight: '700' },
  feedback: { fontSize: 13, lineHeight: 19 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  optionLabel: { fontSize: 15, fontWeight: '600' },
  dialogActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
});
