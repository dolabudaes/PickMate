import { Icon as UiIcon, type IconName } from '../design/Icon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import Reanimated, { FadeInDown, LinearTransition } from 'react-native-reanimated';

import { displayTitle } from '../../lib/format';
import { ownedProductAmount, ownedProductDate, ownedProductMinorAmount, ownedProductMoney } from '../../lib/ownedProducts';
import type {
  ShoppingPlan, ShoppingPlanDelegation, ShoppingPlanDraft, ShoppingPlanItem, ShoppingPlanItemInput,
  ShoppingPlanSummary,
} from '../../lib/shoppingPlanner';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import type { Product } from '../../types';
import { acknowledgeAction, motion, MotionPressable, Reveal, useMotionLayout } from '../design/Motion';
import { ProductVisual } from '../ProductVisual';
import { ShoppingResultPhoto, ShoppingResultProduct, shoppingProductStyles } from './ShoppingResultProduct';
import { Action, EmptyState, LoadState, messageFor, Status, useWorkspaceData, useWorkspaceStyles } from './Workspace';

type PlannerProps = {
  initialPlanId?: string;
  initialDraft?: ShoppingPlanDraft;
  onOpenTask?: (taskId: string) => void;
  onChange?: () => void;
};

const blankPlan: ShoppingPlanDraft = { name: '', currency: 'USD', budget_minor: null, deadline: null, items: [] };
const itemReflow = LinearTransition.springify().damping(25).stiffness(290);
const newItem = FadeInDown.duration(motion.component);

function amount(input: string, currency: string) {
  if (!input.trim()) return null;
  const value = ownedProductMinorAmount(input, currency);
  if (value == null) throw Error(`Enter a valid amount in ${currency}.`);
  return value;
}

function dayLabel(date: string) {
  return ownedProductDate(date)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) ?? date;
}

function budgetInput(value: number | null, currency: string) {
  return value == null ? '' : ownedProductAmount(value, currency);
}

function PlannerField({ label, value, onChange, placeholder, numeric, multiline, maxLength = 160 }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  numeric?: boolean;
  multiline?: boolean;
  maxLength?: number;
}) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  return <View style={{ gap: 5 }}>
    <Text style={w.caption}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={placeholder}
      placeholderTextColor={colors.textSoft} keyboardType={numeric ? 'decimal-pad' : 'default'}
      autoCapitalize={numeric ? 'none' : 'sentences'} maxLength={maxLength} multiline={multiline}
      style={[w.input, multiline && { minHeight: 84, textAlignVertical: 'top' }]} />
  </View>;
}

function IconAction({ icon, label, onPress, disabled, checked }: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  checked?: boolean;
}) {
  const { colors } = useDesign();
  return <MotionPressable accessibilityRole={checked == null ? 'button' : 'checkbox'} accessibilityLabel={label}
    accessibilityState={{ checked, disabled }} onPress={onPress} disabled={disabled}
    style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center',
      borderRadius: 12, opacity: disabled ? 0.42 : 1, backgroundColor: pressed ? colors.surfaceMuted : 'transparent' })}>
    <UiIcon name={icon} size={checked == null ? 20 : 25} color={checked ? colors.success : colors.textSecondary} />
  </MotionPressable>;
}

function PlanProgress({ plan, animate = false }: { plan: ShoppingPlanSummary; animate?: boolean }) {
  const { colors, reduceMotion } = useDesign();
  const w = useWorkspaceStyles();
  const total = plan.allocated_minor;
  const animated = useRef(new Animated.Value(total)).current;
  const [display, setDisplay] = useState(total);
  const format = useMemo(() => new Intl.NumberFormat('en-US', { style: 'currency', currency: plan.currency }), [plan.currency]);
  const divisor = 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2);
  useEffect(() => {
    if (reduceMotion || !animate) {
      animated.setValue(total);
      return;
    }
    const id = animated.addListener(({ value }) => setDisplay(Math.round(value)));
    const animation = Animated.timing(animated, { toValue: total, duration: motion.component, easing: motion.easing, useNativeDriver: false });
    animation.start();
    return () => { animation.stop(); animated.removeListener(id); };
  }, [animate, animated, reduceMotion, total]);
  const progress = plan.item_count ? plan.completed_count / plan.item_count : 0;
  const over = plan.budget_minor != null && total > plan.budget_minor;
  const displayedBudget = format.format((animate && !reduceMotion ? display : total) / divisor);
  const allocatedLabel = `${format.format(total / divisor)} allocated${plan.budget_minor == null ? '' : ` of ${format.format(plan.budget_minor / divisor)}`}`;
  const remaining = plan.budget_minor == null ? null : plan.budget_minor - total;
  return <View style={animate ? [plannerStyles.snapshot, { backgroundColor: colors.surface, borderColor: colors.border }] : plannerStyles.progress}>
    {animate && plan.budget_minor != null && <View style={plannerStyles.breakdown}>
      <View style={plannerStyles.figures}>
        <Text style={w.caption}>Budget</Text>
        <Text style={[plannerStyles.figure, { color: colors.textStrong }]}>{format.format(plan.budget_minor / divisor)}</Text>
      </View>
      <View style={plannerStyles.figures}>
        <Text style={w.caption}>Allocated</Text>
        <Text style={[plannerStyles.figure, { color: over ? colors.warning : colors.textStrong }]}>{displayedBudget}</Text>
      </View>
    </View>}
    {animate && plan.budget_minor != null && plan.budget_minor > 0 && <View accessible accessibilityRole='progressbar'
      accessibilityLabel={allocatedLabel} style={[plannerStyles.budgetTrack, { backgroundColor: colors.surfaceMuted }]}>
      <View style={{ height: '100%', width: `${Math.min(1, total / plan.budget_minor) * 100}%`, backgroundColor: over ? colors.warning : colors.brand }} />
    </View>}
    {animate && remaining != null && remaining !== 0 && <Text style={[w.caption, { color: over ? colors.warning : colors.textSecondary }]}>
      {format.format(Math.abs(remaining) / divisor)} {over ? 'over budget' : 'left to allocate'}
    </Text>}
    <View style={w.between}>
      <Text style={w.caption}>{plan.item_count ? `${plan.completed_count} of ${plan.item_count} purchased` : 'No items yet'}</Text>
      {plan.deadline && <Text style={w.caption}>Due {dayLabel(plan.deadline)}</Text>}
    </View>
    {plan.item_count > 0 && <View accessible accessibilityRole="progressbar" accessibilityLabel="Purchased items"
      accessibilityValue={{ min: 0, max: plan.item_count || 1, now: plan.completed_count }}
      style={{ height: 5, borderRadius: 3, backgroundColor: colors.surfaceMuted, overflow: 'hidden' }}>
      <View style={{ height: '100%', width: `${progress * 100}%`, backgroundColor: colors.success }} />
    </View>}
    {(!animate || plan.budget_minor == null) && (total > 0 || plan.budget_minor != null) && <Text accessibilityLabel={allocatedLabel}
      style={[w.caption, over && { color: colors.warning, fontWeight: '700' }]}>
      {displayedBudget} allocated{plan.budget_minor == null ? '' : ` of ${format.format(plan.budget_minor / divisor)}`}
    </Text>}
  </View>;
}

function PlanEditor({ plan, draft, save, cancel }: {
  plan?: ShoppingPlan;
  draft?: ShoppingPlanDraft;
  save: (input: ShoppingPlanDraft) => Promise<void>;
  cancel: () => void;
}) {
  const w = useWorkspaceStyles();
  const starting = plan ?? draft ?? blankPlan;
  const nextKey = useRef(draft?.items.length ?? 0);
  const [name, setName] = useState(starting.name);
  const [currency, setCurrency] = useState(starting.currency);
  const [budget, setBudget] = useState(budgetInput(starting.budget_minor, starting.currency));
  const [deadline, setDeadline] = useState(starting.deadline ?? '');
  const [rows, setRows] = useState(() => (draft?.items ?? []).map((item, key) => ({ ...item, key, amount: budgetInput(item.budget_minor, starting.currency) })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const performSave = async () => {
    if (busy) return;
    const unit = currency.trim().toUpperCase();
    setError('');
    setBusy(true);
    try {
      if (!name.trim()) throw Error('Enter a plan name.');
      if (!/^[A-Z]{3}$/.test(unit)) throw Error('Enter a three-letter currency code.');
      if (deadline.trim() && !ownedProductDate(deadline)) throw Error('Enter a deadline in YYYY-MM-DD format.');
      if (rows.some((item) => !item.name.trim())) throw Error('Name each shopping item or remove the empty row.');
      await save({ name: name.trim(), currency: unit, budget_minor: amount(budget, unit), deadline: deadline.trim() || null,
        items: rows.map((row) => ({ name: row.name.trim(), candidate_ids: row.candidate_ids, budget_minor: amount(row.amount, unit) })) });
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  };
  return <Reveal style={w.block}>
    <Text style={w.section}>{plan ? 'Edit plan' : draft ? 'Review your draft' : 'New shopping plan'}</Text>
    <PlannerField label="Plan name" value={name} onChange={setName} placeholder="Home theater upgrade" />
    <View style={[w.row, { alignItems: 'flex-start' }]}>
      <View style={{ flex: 2, minWidth: 120 }}><PlannerField label="Total budget" value={budget} onChange={setBudget} numeric placeholder="Optional" maxLength={18} /></View>
      <View style={{ flex: 1, minWidth: 76 }}><PlannerField label="Currency" value={currency} onChange={setCurrency} placeholder="USD" maxLength={3} /></View>
    </View>
    <PlannerField label="Purchase deadline" value={deadline} onChange={setDeadline} placeholder="YYYY-MM-DD" maxLength={10} />
    {!plan && <View style={w.block}>
      {rows.map((row, index) => <View key={row.key} style={[w.row, { alignItems: 'flex-end' }]}>
        <View style={{ flex: 2, minWidth: 102 }}><PlannerField label={`Item ${index + 1}${row.candidate_ids.length ? ` · ${row.candidate_ids.length} ${row.candidate_ids.length === 1 ? 'candidate' : 'candidates'}` : ''}`} value={row.name}
          onChange={(value) => setRows((items) => items.map((item) => item.key === row.key ? { ...item, name: value } : item))} /></View>
        <View style={{ flex: 1, minWidth: 69 }}><PlannerField label="Budget" value={row.amount} numeric maxLength={18}
          onChange={(value) => setRows((items) => items.map((item) => item.key === row.key ? { ...item, amount: value } : item))} /></View>
        <IconAction label={`Remove item ${index + 1}`} icon="close-outline" onPress={() => setRows((items) => items.filter((item) => item.key !== row.key))} />
      </View>)}
      {rows.length < 60 && <Action label="Add checklist item" icon="add" onPress={() => {
        const key = nextKey.current++;
        setRows((items) => [...items, { key, name: '', amount: '', budget_minor: null, candidate_ids: [] }]);
      }} />}
    </View>}
    {error ? <Text accessibilityRole="alert" style={w.error}>{error}</Text> : null}
    <View style={w.row}>
      <Action label={busy ? 'Saving…' : 'Save plan'} primary disabled={busy} onPress={() => void performSave()} />
      <Action label="Cancel" disabled={busy} onPress={cancel} />
    </View>
  </Reveal>;
}

function DraftEditor({ onDraft, cancel }: { onDraft: (draft: ShoppingPlanDraft) => void; cancel: () => void }) {
  const { agentApi } = usePickMate();
  const w = useWorkspaceStyles();
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const createDraft = async () => {
    setBusy(true);
    setError('');
    try { onDraft(await agentApi.draftShoppingPlan(goal.trim())); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };
  return <Reveal style={w.block}>
    <Text style={w.section}>Draft with Picki</Text>
    <PlannerField label="What are you shopping for?" value={goal} onChange={setGoal} multiline maxLength={1500}
      placeholder="Home office: monitor, desk lamp, and chair. Budget $600." />
    {error ? <Text accessibilityRole="alert" style={w.error}>{error}</Text> : null}
    <View style={w.row}>
      <Action label={busy ? 'Building draft…' : 'Build draft'} primary icon="sparkles-outline"
        disabled={busy || goal.trim().length < 2} onPress={() => void createDraft()} />
      <Action label="Cancel" disabled={busy} onPress={cancel} />
    </View>
  </Reveal>;
}

function ItemEditor({ item, currency, save, cancel }: {
  item?: ShoppingPlanItem;
  currency: string;
  save: (input: ShoppingPlanItemInput) => Promise<void>;
  cancel: () => void;
}) {
  const { searchCatalog } = usePickMate();
  const w = useWorkspaceStyles();
  const [name, setName] = useState(item?.name ?? '');
  const [budget, setBudget] = useState(budgetInput(item?.budget_minor ?? null, currency));
  const [candidates, setCandidates] = useState(() => (item?.candidates ?? []).map((candidate) => ({ id: candidate.id, name: candidate.name ?? candidate.id })));
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Product[]>([]);
  const [searchNote, setSearchNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const findCandidates = async () => {
    setSearching(true);
    setSearchNote('');
    setMatches([]);
    try {
      const result = await searchCatalog({ q: query.trim(), limit: 8 });
      setMatches(result.items);
      if (!result.items.length) setSearchNote('No catalog products match that search.');
    } catch (e) {
      setSearchNote(messageFor(e));
    } finally { setSearching(false); }
  };
  const performSave = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (!name.trim()) throw Error('Enter an item name.');
      await save({ name: name.trim(), budget_minor: amount(budget, currency), candidate_ids: candidates.map((candidate) => candidate.id) });
    } catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  };
  return <Reveal style={w.panel}>
    <Text style={w.rowTitle}>{item ? 'Edit item' : 'Add an item'}</Text>
    <PlannerField label="Item name" value={name} onChange={setName} placeholder="Bookshelf speakers" />
    <PlannerField label={`Item budget (${currency})`} value={budget} onChange={setBudget} numeric placeholder="Optional" maxLength={18} />
    {candidates.map((candidate) => <View key={candidate.id} style={w.between}>
      <Text style={[w.caption, { flex: 1 }]} numberOfLines={2}>{candidate.name}</Text>
      <IconAction icon="close-outline" label={`Remove ${candidate.name}`} onPress={() => setCandidates((items) => items.filter((product) => product.id !== candidate.id))} />
    </View>)}
    {candidates.length < 8 && <>
      <View style={[w.row, { alignItems: 'flex-end' }]}>
        <View style={[w.shrink, { minWidth: 110 }]}><PlannerField label="Find catalog candidates" value={query} onChange={setQuery} placeholder="Product name or ID" /></View>
        <Action label={searching ? 'Searching…' : 'Search'} disabled={!query.trim() || searching} icon="search-outline" onPress={() => void findCandidates()} />
      </View>
      {searchNote ? <Text accessibilityLiveRegion="polite" style={w.caption}>{searchNote}</Text> : null}
      {matches.map((product) => {
        const selected = candidates.some((candidate) => candidate.id === product.id);
        const label = displayTitle(product);
        return <MotionPressable key={product.id} accessibilityRole="checkbox" accessibilityLabel={label}
          accessibilityState={{ checked: selected }} style={w.listRow} onPress={() => setCandidates((items) => selected
            ? items.filter((candidate) => candidate.id !== product.id) : [...items, { id: product.id, name: label }])}>
          <ProductVisual product={product} compact size={40} />
          <Text style={[w.caption, { flex: 1 }]} numberOfLines={2}>{label}</Text>
          <Text style={w.rowTitle}>{selected ? '✓' : '+'}</Text>
        </MotionPressable>;
      })}
    </>}
    {error ? <Text accessibilityRole="alert" style={w.error}>{error}</Text> : null}
    <View style={w.row}>
      <Action label={busy ? 'Saving…' : 'Save item'} primary disabled={busy} onPress={() => void performSave()} />
      <Action label="Cancel" disabled={busy} onPress={cancel} />
    </View>
  </Reveal>;
}

function ItemDetails({ item, currency, busy, dispatch, onOpenTask }: {
  item: ShoppingPlanItem;
  currency: string;
  busy: boolean;
  dispatch: (input: ShoppingPlanDelegation) => Promise<void>;
  onOpenTask?: (taskId: string) => void;
}) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const [tracking, setTracking] = useState<string>();
  const [target, setTarget] = useState(budgetInput(currency === 'USD' ? item.budget_minor : null, 'USD'));
  const [error, setError] = useState('');
  const need = item.tasks.find((task) => task.kind === 'need_watch');
  const schedule = async (input: ShoppingPlanDelegation) => {
    setError('');
    try { await dispatch(input); setTracking(undefined); }
    catch (e) { setError(messageFor(e)); }
  };
  const track = (productId: string) => {
    try {
      const value = amount(target, 'USD');
      if (value == null) throw Error('Enter a target price in USD.');
      void schedule({ kind: 'price_tracking', product_id: productId, target_price_minor: value });
    } catch (e) { setError(messageFor(e)); }
  };
  return <Reveal style={w.block}>
    {item.candidates.length > 0 && <>
      <Text accessibilityRole='header' style={w.rowTitle}>Candidates · {item.candidates.length}</Text>
      <View style={shoppingProductStyles.grid}>
        {item.candidates.map((candidate) => <View key={candidate.id} style={shoppingProductStyles.column}>
          {candidate.name ? <ShoppingResultProduct id={candidate.id} title={candidate.name}
            price={candidate.reference_price_minor == null ? undefined : ownedProductMoney(candidate.reference_price_minor, candidate.currency ?? 'USD')}
            detail={candidate.reference_price_minor == null ? undefined : 'Catalog price'} />
            : <Text style={w.caption}>Catalog listing {candidate.id} is unavailable.</Text>}
        </View>)}
      </View>
    </>}
    {!item.purchased && item.candidates.map((candidate) => {
      const task = item.tasks.find((link) => link.kind === 'price_tracking' && link.product_id === candidate.id);
      if (!candidate.name || task) return null;
      const title = displayTitle({ id: candidate.id, name: candidate.name, brand: '' });
      return <View key={candidate.id} style={{ gap: 8 }}>
        {tracking !== candidate.id && <Action label={`Track ${title}`} icon="trending-down-outline"
          disabled={busy} onPress={() => { setError(''); setTracking(candidate.id); }} />}
        {tracking === candidate.id && <View style={w.block}>
          <PlannerField label={`Target price for ${title} (USD)`} value={target} onChange={setTarget} numeric maxLength={18} />
          <View style={w.row}>
            <Action label="Start Price Watch" primary disabled={busy} onPress={() => track(candidate.id)} />
            <Action label="Cancel" disabled={busy} onPress={() => { setTracking(undefined); setError(''); }} />
          </View>
        </View>}
      </View>;
    })}
    {!need && !item.purchased && (currency === 'USD' || item.budget_minor == null) && <Action label="Watch for matches" icon="eye-outline" disabled={busy}
      onPress={() => void schedule({ kind: 'need_watch', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' })} />}
    {!need && !item.purchased && currency !== 'USD' && item.budget_minor != null && <Text style={w.caption}>
      Catalog watches need a USD budget. Clear this item's budget to watch without a price limit.</Text>}
    {item.tasks.length ? <Text style={w.rowTitle}>Linked tasks</Text> : null}
    {item.tasks.map((task) => <MotionPressable key={task.id} accessibilityRole={onOpenTask ? 'button' : undefined}
      accessibilityLabel={onOpenTask ? `Open ${task.title}` : undefined} onPress={onOpenTask ? () => onOpenTask(task.id) : undefined} style={w.listRow}>
      <View style={w.shrink}><Text style={w.caption} numberOfLines={2}>{task.title}</Text><Status status={task.status} kind={task.kind} /></View>
      {onOpenTask && <UiIcon name="chevron-forward" size={15} color={colors.textSoft} />}
    </MotionPressable>)}
    {error ? <Text accessibilityRole="alert" style={w.error}>{error}</Text> : null}
  </Reveal>;
}

function PlanDetail({ planId, back, onChange, onOpenTask }: { planId: string; back: () => void } & Pick<PlannerProps, 'onChange' | 'onOpenTask'>) {
  const { agentApi } = usePickMate();
  const { colors, reduceMotion } = useDesign();
  const w = useWorkspaceStyles();
  const layout = useMotionLayout();
  const read = useCallback(() => agentApi.shoppingPlan(planId), [agentApi, planId]);
  const { data: plan, error, refresh, setData } = useWorkspaceData(read);
  const [editing, setEditing] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [itemEditor, setItemEditor] = useState<ShoppingPlanItem | 'new'>();
  const [expanded, setExpanded] = useState<string>();
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const replace = (updated: ShoppingPlan) => {
    layout();
    setData(updated);
    void refresh();
    onChange?.();
  };
  const change = async (request: () => Promise<ShoppingPlan>, feedback = false) => {
    setFailed('');
    setBusy(true);
    try { replace(await request()); if (feedback) acknowledgeAction(); }
    catch (e) { setFailed(messageFor(e)); }
    finally { setBusy(false); }
  };
  const confirm = (title: string, message: string, onPress: () => void) => {
    Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress }]);
  };
  if (!plan) return <View style={w.block}>
    <Action icon="arrow-back-outline" label="All plans" onPress={back} />
    <LoadState error={error} retry={() => void refresh()} />
  </View>;
  if (editing) return <PlanEditor plan={plan} cancel={() => setEditing(false)} save={async ({ items, ...fields }) => {
    replace(await agentApi.updateShoppingPlan(plan.id, fields));
    setEditing(false);
  }} />;
  const move = (index: number, offset: number) => {
    const order = plan.items.map((item) => item.id);
    [order[index], order[index + offset]] = [order[index + offset], order[index]];
    void change(() => agentApi.reorderShoppingPlanItems(plan.id, order));
  };
  return <Reveal style={w.block}>
    <View style={plannerStyles.planHeading}>
      <MotionPressable accessibilityRole="button" accessibilityLabel={`${plan.name}, all shopping plans`} onPress={back}
        style={plannerStyles.planPicker}>
        <Text accessibilityRole="header" style={[w.section, plannerStyles.planName]}>{plan.name}</Text>
        <UiIcon name='chevron-down' size={18} color={colors.textSecondary} />
      </MotionPressable>
      <MotionPressable accessibilityRole='button' accessibilityLabel='Plan options' accessibilityState={{ expanded: showOptions }}
        onPress={() => { layout(); setShowOptions((open) => !open); }} style={plannerStyles.planOptions}>
        <UiIcon name='ellipsis-horizontal' size={22} color={colors.textSecondary} />
      </MotionPressable>
    </View>
    {showOptions && <View style={w.row}>
      <Action label="Edit plan" icon="pencil-outline" disabled={busy} onPress={() => { setShowOptions(false); setEditing(true); }} />
      <Action label="Delete plan" icon="trash-outline" disabled={busy} onPress={() => confirm('Delete this plan?',
        'Its checklist will be removed. Linked tasks stay in your AI workspace.', () => {
          setBusy(true);
          void agentApi.deleteShoppingPlan(plan.id).then(() => { onChange?.(); back(); }).catch((e) => {
            setFailed(messageFor(e)); setBusy(false);
          });
        })} />
    </View>}
    <PlanProgress plan={plan} animate />
    {failed || error ? <Text accessibilityRole="alert" style={w.error}>{failed || error}</Text> : null}
    <View style={w.between}>
      <Text accessibilityRole='header' style={[w.section, { fontSize: 19 }]}>Checklist</Text>
      {itemEditor == null && <Action label="Add item" primary icon="add" disabled={busy || plan.item_count >= 60}
        onPress={() => { layout(); setItemEditor('new'); }} />}
    </View>
    {itemEditor === 'new' && <ItemEditor currency={plan.currency} cancel={() => { layout(); setItemEditor(undefined); }}
      save={async (input) => { replace(await agentApi.addShoppingPlanItem(plan.id, input)); setItemEditor(undefined); }} />}
    {!plan.items.length && itemEditor == null && <EmptyState title="Your checklist is empty" />}
    {plan.items.map((item, index) => <Reanimated.View key={item.id} layout={reduceMotion ? undefined : itemReflow}
      entering={reduceMotion ? undefined : newItem} style={[plannerStyles.item, { borderBottomColor: colors.border }]}>
      <View style={[w.row, { flexWrap: 'nowrap' }]}>
        <IconAction label={item.purchased ? `Reopen ${item.name}` : `Mark ${item.name} purchased`} checked={item.purchased}
          icon={item.purchased ? 'checkmark-circle' : 'ellipse-outline'} disabled={busy}
          onPress={() => void change(() => agentApi.updateShoppingPlanItem(plan.id, item.id, { purchased: !item.purchased }), true)} />
        <MotionPressable style={plannerStyles.itemDisclosure} accessibilityRole="button"
          accessibilityState={{ expanded: expanded === item.id || (itemEditor !== 'new' && itemEditor?.id === item.id) }}
          onPress={() => { layout(); setExpanded(expanded === item.id ? undefined : item.id); }}>
          <View style={w.shrink}>
            <Text style={[w.rowTitle, item.purchased && { color: colors.textSecondary, textDecorationLine: 'line-through' }]}>{item.name}</Text>
            {(item.budget_minor != null || item.candidates.length > 0) && <Text style={w.caption}>{[
              item.budget_minor != null ? ownedProductMoney(item.budget_minor, plan.currency) : null,
              item.candidates.length ? `${item.candidates.length} ${item.candidates.length === 1 ? 'candidate' : 'candidates'}` : null,
            ].filter(Boolean).join(' · ')}</Text>}
          </View>
          <UiIcon name={expanded === item.id ? 'chevron-up-outline' : 'chevron-down-outline'} size={19} color={colors.textSecondary} />
        </MotionPressable>
      </View>
      {expanded !== item.id && (itemEditor === 'new' || itemEditor?.id !== item.id) && item.candidates.some((candidate) => candidate.name) &&
        <View style={plannerStyles.candidatePreviews} accessibilityElementsHidden importantForAccessibility='no-hide-descendants'>
          {item.candidates.filter((candidate) => candidate.name).slice(0, 4).map((candidate) => <View key={candidate.id} style={plannerStyles.previewPhoto}>
            <ShoppingResultPhoto id={candidate.id} />
          </View>)}
        </View>}
      {itemEditor !== 'new' && itemEditor?.id === item.id ? <ItemEditor item={itemEditor} currency={plan.currency}
        cancel={() => { layout(); setItemEditor(undefined); }}
        save={async (input) => { replace(await agentApi.updateShoppingPlanItem(plan.id, item.id, input)); setItemEditor(undefined); }} />
      : expanded === item.id && <View style={[w.block, { paddingHorizontal: 5, paddingBottom: 8 }]}>
        <ItemDetails item={item} currency={plan.currency} busy={busy} onOpenTask={onOpenTask} dispatch={async (input) => {
          setBusy(true);
          try { replace((await agentApi.delegateShoppingPlanItem(plan.id, item.id, input)).plan); acknowledgeAction(); }
          finally { setBusy(false); }
        }} />
        <View style={w.row}>
          <Action label="Edit item" icon="pencil-outline" disabled={busy} onPress={() => { layout(); setItemEditor(item); }} />
          {plan.items.length > 1 && <>
            <IconAction label={`Move ${item.name} up`} icon="arrow-up-outline" disabled={busy || index === 0} onPress={() => move(index, -1)} />
            <IconAction label={`Move ${item.name} down`} icon="arrow-down-outline" disabled={busy || index === plan.items.length - 1} onPress={() => move(index, 1)} />
          </>}
          <Action label="Delete item" icon="trash-outline" disabled={busy} onPress={() => confirm('Delete this item?',
            'Linked tasks stay in your AI workspace.', () => void change(() => agentApi.deleteShoppingPlanItem(plan.id, item.id)))} />
        </View>
      </View>}
    </Reanimated.View>)}
  </Reveal>;
}

export function ShoppingPlanner({ initialPlanId, initialDraft, onChange, onOpenTask }: PlannerProps) {
  const { agentApi } = usePickMate();
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const layout = useMotionLayout();
  const read = useCallback(() => agentApi.shoppingPlans(), [agentApi]);
  const { data: plans, error, refresh } = useWorkspaceData(read);
  const [selected, setSelected] = useState(initialPlanId);
  const [form, setForm] = useState<'new' | 'draft' | 'review' | undefined>(initialDraft ? 'review' : undefined);
  const [draft, setDraft] = useState(initialDraft);
  useEffect(() => {
    if (initialPlanId) { setSelected(initialPlanId); setForm(undefined); }
  }, [initialPlanId]);
  useEffect(() => {
    if (initialDraft) { setSelected(undefined); setDraft(initialDraft); setForm('review'); }
  }, [initialDraft]);
  const updateList = () => { void refresh(); onChange?.(); };
  if (selected) return <PlanDetail key={selected} planId={selected} back={() => { layout(); setSelected(undefined); void refresh(); }}
    onOpenTask={onOpenTask} onChange={updateList} />;
  if (form === 'draft') return <DraftEditor cancel={() => setForm(undefined)} onDraft={(value) => { setDraft(value); setForm('review'); }} />;
  if (form) return <PlanEditor draft={form === 'review' ? draft : undefined} cancel={() => setForm(undefined)} save={async (input) => {
    const created = await agentApi.createShoppingPlan(input);
    acknowledgeAction();
    setForm(undefined);
    setSelected(created.id);
    updateList();
  }} />;
  return <Reveal style={w.block}>
    {Platform.OS !== 'web' && <Text accessibilityRole='header' style={[w.section, plannerStyles.planName]}>Shopping Plans</Text>}
    <View style={w.row}>
      <Action label="New plan" icon="add" primary onPress={() => setForm('new')} />
      <Action label="Draft with Picki" icon="sparkles-outline" onPress={() => setForm('draft')} />
    </View>
    {!plans ? <LoadState error={error} retry={() => void refresh()} /> : null}
    {plans && error ? <Text accessibilityRole="alert" style={w.error}>{error}</Text> : null}
    {plans?.length === 0 && <EmptyState title="No shopping plans yet" message="Create a checklist for your next purchase or project." />}
    {plans?.map((plan) => <MotionPressable key={plan.id} accessibilityRole="button" accessibilityLabel={`Open plan ${plan.name}`}
      onPress={() => { layout(); setSelected(plan.id); }} style={({ pressed }) => [plannerStyles.listPlan,
        { backgroundColor: pressed ? colors.surfaceMuted : colors.surface, borderColor: colors.border }]}>
      <View style={w.between}>
        <View style={[plannerStyles.planIcon, { backgroundColor: colors.surfaceRaised }]}><UiIcon name='list-outline' size={19} color={colors.brandInk} /></View>
        <Text style={[w.rowTitle, { flex: 1 }]} numberOfLines={2}>{plan.name}</Text>
        <UiIcon name="chevron-forward" size={17} color={colors.textSoft} />
      </View>
      <PlanProgress plan={plan} />
    </MotionPressable>)}
  </Reveal>;
}

const plannerStyles = StyleSheet.create({
  progress: { gap: 7 },
  snapshot: { borderRadius: 17, borderWidth: StyleSheet.hairlineWidth, gap: 9, padding: 15 },
  breakdown: { flexDirection: 'row', gap: 16, marginBottom: 3 }, figures: { flex: 1, gap: 3 },
  figure: { fontSize: 24, fontWeight: '800', letterSpacing: -0.65, fontVariant: ['tabular-nums'] },
  budgetTrack: { height: 5, borderRadius: 3, overflow: 'hidden' },
  planHeading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  planPicker: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  planName: { fontSize: 27, fontWeight: '800', letterSpacing: -0.7, flexShrink: 1 },
  planOptions: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  item: { gap: 8, paddingBottom: 7, borderBottomWidth: StyleSheet.hairlineWidth },
  itemDisclosure: { flex: 1, minWidth: 0, minHeight: 48, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: 7 },
  candidatePreviews: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, paddingLeft: 46, paddingBottom: 5 },
  previewPhoto: { width: 52 },
  listPlan: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 13, gap: 9 },
  planIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
