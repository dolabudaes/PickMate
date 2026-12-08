import { Icon as UiIcon } from '../design/Icon';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { BackHandler, Platform, StyleSheet, Text, View } from 'react-native';
import type { AgentTask, AgentTaskKind, AgentTaskStatus } from '../../lib/agentWorkspace';
import type { WorkspaceModule } from '../../lib/workspaceModules';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { motion, MotionPressable, Reveal, useMotionLayout } from '../design/Motion';
import { useResponsiveLayout } from '../responsive';
import { Action, LoadState, Page, TaskRow, taskKinds, useWorkspaceData, useWorkspaceStyles } from './Workspace';
import { TaskEditor } from './TaskEditor';
import { TaskRecord } from './TaskRecord';
import { ProductCareRecords } from './ServiceRecords';
import { Reminders } from './Reminders';

const filters = [
  { id: 'active', label: 'Active', empty: 'No active tasks', icon: 'time-outline' },
  { id: 'blocked', label: 'Needs attention', empty: 'Nothing needs attention', icon: 'flag-outline' },
  { id: 'completed', label: 'Completed', empty: 'No completed tasks', icon: 'checkmark-circle-outline' },
  { id: 'paused', label: 'Paused', empty: 'No paused tasks', icon: 'pause-circle-outline' },
] as const;
type Filter = (typeof filters)[number]['id'];

function groupFor(status: AgentTaskStatus): Filter {
  return status === 'failed' ? 'blocked' : status;
}

export function TasksWorkspace({ module }: { module?: WorkspaceModule } = {}) {
  const { taskId, productId, productName, create, kind, edit, fromChat, fromDraft, fromUpdates, fromTasks } = useLocalSearchParams<
    { taskId?: string; productId?: string; productName?: string; create?: string; kind?: string; edit?: string; fromChat?: string; fromDraft?: string; fromUpdates?: string; fromTasks?: string }
  >();
  const { agentApi, getProduct, pickiDraftProductIds } = usePickMate();
  const { colors, reduceMotion } = useDesign();
  const w = useWorkspaceStyles();
  const animateLayout = useMotionLayout();
  const { data, setData, error, refresh } = useWorkspaceData(useCallback(() => agentApi.agentTasks(), [agentApi]));
  const { width } = useResponsiveLayout();
  const wide = width >= 1160;
  const [filter, setFilter] = useState<Filter | null>(null);
  const [showCareFollowups, setShowCareFollowups] = useState(false);
  const creating = Boolean(productId || create);
  const initialKind = (kind && Object.prototype.hasOwnProperty.call(taskKinds, kind) ? kind as AgentTaskKind : undefined) ?? module?.kinds?.[0];
  const moduleId = module?.id;
  const select = (id: string, editing = false) => router.replace({ pathname: '/ai', params: {
    view: 'tasks', module: moduleId, taskId: id, fromChat, edit: editing ? '1' : undefined,
  } });
  const close = useCallback(() => router.replace({ pathname: '/ai', params: {
    view: fromUpdates === '1' ? 'updates' : fromChat === '1' ? 'chat' : 'tasks',
    module: fromChat || fromUpdates ? undefined : moduleId, fromTasks: fromUpdates === '1' ? fromTasks : undefined,
  } }), [fromChat, fromTasks, fromUpdates, moduleId]);
  const backToTasks = () => router.replace({ pathname: '/ai', params: { view: fromChat === '1' ? 'chat' : 'tasks' } });
  const clearEdit = useCallback(() => router.setParams({ edit: '' }), []);
  const createTask = () => router.replace({ pathname: '/ai', params: { view: 'tasks', module: moduleId, create: '1', fromChat } });
  const draftProducts = fromDraft === '1' && pickiDraftProductIds.length <= 5 ? pickiDraftProductIds.flatMap((id) => {
    const product = getProduct(id);
    return product ? [product] : [];
  }) : [];
  useFocusEffect(useCallback(() => {
    if (Platform.OS === 'web' || (!taskId && !creating)) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => back.remove();
  }, [close, creating, taskId]));

  const groups: Record<Filter, AgentTask[]> = { active: [], blocked: [], completed: [], paused: [] };
  const moduleTasks = data?.filter((task) => !module?.kinds || module.kinds.includes(task.kind));
  moduleTasks?.forEach((task) => groups[groupFor(task.status)].push(task));
  const current = data?.find((task) => task.id === taskId);
  const firstNonEmpty = filters.find((item) => groups[item.id].length);
  const currentFilter = filter ?? (current && groupFor(current.status)) ?? firstNonEmpty?.id ?? 'active';
  const activeFilter = filters.find((item) => item.id === currentFilter) ?? filters[0];
  const visible = groups[currentFilter];
  const selected = taskId || (wide && !creating ? visible[0]?.id : undefined);
  const order = visible.map((task) => task.id).join(',');
  const rowsRef = useRef<View>(null);
  const rowPositions = useRef(new Map<string, number>());
  const lastGroup = useRef<Filter>();
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !rowsRef.current) {
      rowPositions.current.clear();
      return;
    }
    const elements = Array.from((rowsRef.current as unknown as HTMLElement).children) as HTMLElement[];
    const nextPositions = new Map<string, number>();
    const ids = order.split(',');
    elements.forEach((element, index) => {
      const task = ids[index];
      const top = element.offsetTop;
      nextPositions.set(task, top);
      const previousTop = rowPositions.current.get(task);
      if (!reduceMotion && lastGroup.current === currentFilter && previousTop != null && previousTop !== top) {
        element.animate?.([{ transform: `translateY(${previousTop - top}px)` }, { transform: 'none' }], {
          duration: motion.component, easing: 'ease-out',
        });
      }
    });
    rowPositions.current = nextPositions;
    lastGroup.current = currentFilter;
  }, [creating, currentFilter, order, reduceMotion, taskId, wide]);

  function updateTask(task: AgentTask) {
    animateLayout();
    setData((previous) => {
      if (!previous) return previous;
      return previous.some((item) => item.id === task.id)
        ? previous.map((item) => item.id === task.id ? task : item)
        : [task, ...previous];
    });
    void refresh();
  }

  const startPurchaseAdjustment = (task: AgentTask) => router.push({ pathname: '/my-stuff', params: { section: 'owned', purchase: task.asset_id ?? undefined } });
  function removeTask(id: string) {
    animateLayout();
    setData((previous) => previous?.filter((task) => task.id !== id) ?? previous);
    void refresh();
  }

  function removeSelected() {
    if (selected) removeTask(selected);
    close();
  }

  if (Platform.OS !== 'web' && taskId && !wide && !creating) {
    const backLabel = fromUpdates === '1' ? 'Updates' : fromChat ? 'Picki' : module?.label ?? 'My Tasks';
    return <TaskRecord key={taskId} id={taskId} editRequested={edit === '1'} onEditConsumed={clearEdit}
      changed={updateTask} removed={removeSelected} onOpenAdjustmentPurchase={startPurchaseAdjustment}
      renderPage={(content, footer) => <Page flushTop footer={footer}>
        <MotionPressable accessibilityRole='button' accessibilityLabel={`Back to ${backLabel}`} onPress={close} style={styles.back}>
          <UiIcon name='chevron-back' size={21} color={colors.textStrong} />
          <Text style={[styles.backLabel, { color: colors.textStrong }]}>{backLabel}</Text>
        </MotionPressable>
        {content}
      </Page>} />;
  }

  if (Platform.OS !== 'web' && !taskId && !creating && (moduleId === 'reminders' || moduleId === 'care')) {
    const reminders = moduleId === 'reminders';
    const backLabel = fromChat === '1' ? 'Chat' : 'My Tasks';
    const title = reminders ? 'Reminders' : 'Product Care';
    return <Page flushTop>
      <MotionPressable accessibilityRole='button' accessibilityLabel={`Back to ${backLabel}`} onPress={backToTasks} style={styles.back}>
        <UiIcon name='chevron-back' size={21} color={colors.textStrong} />
        <Text style={[styles.backLabel, { color: colors.textStrong }]}>{backLabel}</Text>
      </MotionPressable>
      <View style={w.between}>
        <Text accessibilityRole='header' style={[w.section, { fontSize: 30, fontWeight: '800', flexShrink: 1 }]}>{title}</Text>
        <MotionPressable accessibilityRole='button' accessibilityLabel={module?.createLabel}
          onPress={createTask} style={[styles.add, { backgroundColor: colors.brandSoft }]}>
          <UiIcon name='add' size={25} color={colors.brandInk} />
        </MotionPressable>
      </View>
      {!reminders && <ProductCareRecords tasks={moduleTasks} fromChat={fromChat === '1'} />}
      {(!data || error) && <LoadState error={error} retry={() => void refresh()} />}
      {moduleTasks && (reminders ? <Reminders tasks={moduleTasks} onOpen={select} onEdit={(id) => select(id, true)} onChange={updateTask} onRemove={removeTask} />
        : moduleTasks.length > 0 && <View>
          <MotionPressable accessibilityRole='button' accessibilityState={{ expanded: showCareFollowups }}
            style={[styles.careDisclosure, { borderColor: colors.border }]}
            onPress={() => { animateLayout(); setShowCareFollowups((open) => !open); }}>
            <Text style={[w.rowTitle, { flex: 1 }]}>Follow-ups</Text>
            <Text style={w.caption}>{moduleTasks.length}</Text>
            <UiIcon name={showCareFollowups ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSoft} />
          </MotionPressable>
          {showCareFollowups && moduleTasks.map((task) => <TaskRow key={task.id} task={task} compact onPress={() => select(task.id)} />)}
        </View>)}
    </Page>;
  }

  return (
    <Page key={wide ? 'tasks' : creating ? 'create' : taskId || 'tasks'}>
      {!wide && taskId && !creating ? (
        <Action label={fromUpdates ? 'Updates' : fromChat ? 'Picki' : module?.label ?? 'My Tasks'} icon='arrow-back' onPress={close} />
      ) : (
        <Reveal phase='page' style={w.block}>
          <Action label={fromChat ? 'Chat' : 'My Tasks'} icon='chevron-back' onPress={backToTasks} />
          <View style={w.between}>
            <Text accessibilityRole='header' style={[w.section, { fontSize: 25, flexShrink: 1 }]}>{module?.label ?? 'All tasks'}</Text>
            {!creating && <Action primary icon='add' label={module?.createLabel ?? 'New task'} onPress={createTask} />}
          </View>
          {module && Platform.OS === 'web' && <Text style={w.body}>{module.description}</Text>}
        </Reveal>
      )}
      {!creating && !taskId && module?.id === 'care' && <ProductCareRecords />}
      {creating ? (
        <TaskEditor
          key={`${productId || 'new'}:${initialKind || 'default'}`}
          productId={productId}
          productName={productName}
          initialProducts={draftProducts.length === pickiDraftProductIds.length ? draftProducts : undefined}
          initialKind={initialKind}
          allowedKinds={module?.kinds}
          cancel={close}
          done={(id, task) => {
            setFilter('active');
            updateTask(task);
            select(id);
          }}
        />
      ) : (
        <View style={[styles.workspace, wide && styles.split]}>
          {(!taskId || wide) && (
            <View style={[styles.list, wide && { flex: 0.86 }]}>
              <View style={[styles.filters, { backgroundColor: colors.surfaceMuted }]}>
                {filters.map(({ id, label }) => {
                  const selectedFilter = currentFilter === id;
                  const count = groups[id].length;
                  return (
                    <MotionPressable
                      key={id}
                      accessibilityRole='button'
                      accessibilityLabel={label}
                      accessibilityHint={data ? `${count} ${count === 1 ? 'task' : 'tasks'}` : undefined}
                      accessibilityState={{ selected: selectedFilter }}
                      style={[styles.filterButton, selectedFilter && { backgroundColor: colors.surfaceRaised }]}
                      onPress={() => {
                        if (selectedFilter && !taskId) return;
                        animateLayout();
                        setFilter(id);
                        if (taskId) close();
                      }}
                    >
                      <Text style={[styles.filterLabel, { color: selectedFilter ? colors.textStrong : colors.textSecondary }]}>{label}</Text>
                      {data && <Text style={[styles.filterCount, { color: selectedFilter ? colors.brandInk : colors.textSecondary }]}>{count}</Text>}
                    </MotionPressable>
                  );
                })}
              </View>
              {(!data || error) && <LoadState error={error} retry={() => void refresh()} />}
              {data && !visible.length && (
                <Reveal playKey={currentFilter} style={[styles.empty, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <UiIcon name={moduleTasks?.length ? activeFilter.icon : module?.icon ?? 'checkbox-outline'} size={23} color={colors.brandInk} />
                  <Text style={w.rowTitle}>{moduleTasks?.length ? activeFilter.empty : 'No tasks yet'}</Text>
                  {!moduleTasks?.length && <Action icon='add' label={module?.createLabel ?? 'Create a task'} onPress={createTask} />}
                </Reveal>
              )}
              {visible.length > 0 && (
                <Reveal playKey={currentFilter}>
                  <View ref={rowsRef} style={[styles.rows, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    {visible.map((task) => (
                      <View key={task.id}>
                        <TaskRow
                          task={task}
                          onPress={() => {
                            setFilter(currentFilter);
                            select(task.id);
                          }}
                          selected={task.id === selected}
                        />
                      </View>
                    ))}
                  </View>
                </Reveal>
              )}
            </View>
          )}
          {selected && (
            <View style={styles.detail}>
              <TaskRecord
                key={selected}
                id={selected}
                editRequested={selected === taskId && edit === '1'}
                onEditConsumed={clearEdit}
                changed={(task) => {
                  if (!taskId) {
                    setFilter(currentFilter);
                    select(task.id);
                  }
                  updateTask(task);
                }}
                onOpenAdjustmentPurchase={startPurchaseAdjustment}
                removed={removeSelected}
              />
            </View>
          )}
        </View>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  add: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  careDisclosure: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 9, borderTopWidth: StyleSheet.hairlineWidth },
  back: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, minHeight: 44, paddingRight: 12 },
  backLabel: { fontSize: 15, fontWeight: '700' },
  workspace: { gap: 20 },
  split: { flexDirection: 'row', alignItems: 'flex-start', gap: 26 },
  list: { gap: 15, minWidth: 0 },
  detail: { flex: 1.3, minWidth: 0 },
  filters: { flexDirection: 'row', alignItems: 'stretch', gap: 3, borderRadius: 13, padding: 4 },
  filterButton: { flex: 1, minWidth: 0, minHeight: 48, borderRadius: 10, paddingHorizontal: 3, paddingVertical: 4, gap: 1, justifyContent: 'center', alignItems: 'center' },
  filterLabel: { fontSize: 12, lineHeight: 14, fontWeight: '700', textAlign: 'center' },
  filterCount: { fontSize: 12, lineHeight: 15, fontVariant: ['tabular-nums'], fontWeight: '600' },
  rows: { position: 'relative', borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  empty: { alignItems: 'center', paddingVertical: 24, paddingHorizontal: 18, gap: 9, borderWidth: 1, borderRadius: 16 },
});
