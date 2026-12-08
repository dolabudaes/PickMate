import { Icon as UiIcon } from './design/Icon';
import { useMemo, useState } from 'react';
import { StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import type { ShoppingMemory } from '../lib/shoppingTurn';
import { usePickMate } from '../store/PickMateStore';
import { radius, useDesign, type DesignColors } from '../theme';
import { MotionPressable, useMotionLayout } from './design/Motion';
import { partitionTasteMemories, preferenceDisplayLabel, tasteCategories, tasteCategory } from '../lib/tasteInsights';
import { useResponsiveLayout } from './responsive';

export function MyTastePanel({
  compact = false,
  grouped = false,
  memories,
  memoryEnabled,
  memoryUpdating = false,
  onToggleMemory,
  onForget,
  onSavePreference,
  onSetPriority,
  onConfirmPreference,
  onDismissPreference,
}: {
  compact?: boolean;
  grouped?: boolean;
  memories: ShoppingMemory[];
  memoryEnabled: boolean;
  memoryUpdating?: boolean;
  onToggleMemory: (enabled: boolean) => void;
  onForget: (id: string) => void | Promise<void>;
  onSavePreference: (id: string, label: string, category?: string) => Promise<void>;
  onConfirmPreference: (id: string) => Promise<void>;
  onSetPriority: (id: string, priority: number) => Promise<void>;
  onDismissPreference: (id: string) => Promise<void>;
}) {
  const { addTaste } = usePickMate();
  const { colors } = useDesign();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const animateLayout = useMotionLayout();
  const layout = useResponsiveLayout();
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [newPreference, setNewPreference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [category, setCategory] = useState<(typeof tasteCategories)[number]['key']>('price_value');

  const partition = useMemo(() => partitionTasteMemories(memories), [memories]);
  const confirmed = grouped ? partition.confirmed.filter((item) => tasteCategory(item) === category) : partition.confirmed;
  const pending = grouped ? partition.pending.filter((item) => tasteCategory(item) === category) : partition.pending;
  const activeCategory = tasteCategories.find(({ key }) => key === category);
  const preferenceLabel = (item: ShoppingMemory) => grouped
    ? item.label || item.normalizedPreference || item.value
    : preferenceDisplayLabel(item);

  function toggleEditing() {
    animateLayout();
    if (!editing) setDrafts(Object.fromEntries(partition.confirmed.map((item) => [item.id, preferenceLabel(item)])));
    setEditing((value) => !value);
  }

  async function update(action: () => void | Promise<void>, failure: string) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  async function renamePreference(item: ShoppingMemory) {
    const next = (drafts[item.id] ?? preferenceLabel(item)).trim();
    if (!next || next === preferenceLabel(item)) return;
    await update(() => onSavePreference(item.id, next, grouped ? category : undefined), 'Could not edit this preference. Try again.');
  }

  async function addPreference() {
    const next = newPreference.trim();
    if (!next) return;
    await update(async () => {
      await addTaste(next, grouped ? category : undefined);
      animateLayout();
      setNewPreference('');
    }, 'Could not add this preference. Try again.');
  }

  async function resolvePending(id: string, action: 'confirm' | 'dismiss') {
    await update(() => action === 'confirm' ? onConfirmPreference(id) : onDismissPreference(id), 'Could not update this suggestion. Try again.');
  }

  function movePreference(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= confirmed.length) return;
    const ordered = [...partition.confirmed];
    const from = ordered.indexOf(confirmed[index]);
    const to = ordered.indexOf(confirmed[target]);
    [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
    const step = 100 / Math.max(1, ordered.length - 1);
    void update(async () => {
      for (const [itemIndex, item] of ordered.entries()) {
        const priority = Math.max(0, Math.round(100 - itemIndex * step));
        if (item.priority !== priority) await onSetPriority(item.id, priority);
      }
    }, 'Could not finish reordering your preferences. Try again.');
  }

  return (
    <View style={[styles.shell, compact && (layout.isDesktop ? styles.shellCompact : styles.shellMobile)]}>
      <View style={styles.header}>
        {!grouped && <Text accessibilityRole="header" style={[styles.title, !layout.isDesktop && styles.titleMobile]}>My Taste</Text>}
        <View style={styles.headerActions}>
          <MotionPressable accessibilityRole="button" accessibilityLabel={editing ? 'Done editing' : grouped ? 'Edit preferences' : 'Edit'}
            disabled={busy} onPress={toggleEditing} style={styles.editMode}>
            <Text style={styles.editModeText}>{editing ? 'Done' : grouped ? 'Edit preferences' : 'Edit'}</Text>
          </MotionPressable>
          {!grouped && <Switch accessibilityLabel="Personalization" accessibilityState={{ busy: memoryUpdating }} value={memoryEnabled} disabled={memoryUpdating}
            onValueChange={onToggleMemory} trackColor={{ true: colors.brandSoft, false: colors.borderStrong }} thumbColor={memoryEnabled ? colors.brand : colors.surfaceRaised} />}
        </View>
      </View>

      {grouped && <>
        <View accessibilityRole="tablist" accessibilityLabel="Shopping preference categories" style={styles.bubbleWrap}>
          {tasteCategories.map(({ key, label }) => (
            <MotionPressable key={key} accessibilityRole="tab" accessibilityState={{ selected: key === category, disabled: busy }}
              disabled={busy} style={[styles.category, key === category && styles.categorySelected]} onPress={() => {
                animateLayout();
                setCategory(key);
                setNewPreference('');
                setError('');
              }}>
              <Text style={[styles.categoryLabel, key === category && styles.categoryLabelSelected]}>{label}</Text>
            </MotionPressable>
          ))}
        </View>
        <Text accessibilityRole="header" style={styles.categoryTitle}>{activeCategory?.label}</Text>
      </>}
      {!compact && !confirmed.length && !pending.length && !editing ? (
        <Text style={styles.empty}>{grouped ? 'No preferences saved in this category.' : 'Add preferences you want Picki to remember, such as a brand, size, or preferred style.'}</Text>
      ) : null}
      <View style={[styles.bubbleWrap, !grouped && !memoryEnabled && styles.muted]}>
        {confirmed.map((item, index) => editing ? (
          <View key={item.id} style={styles.editBubble}>
            <TextInput
              accessibilityLabel={`Rename preference ${index + 1}`}
              value={drafts[item.id] ?? preferenceLabel(item)}
              maxLength={100}
              onChangeText={(value) => setDrafts((current) => ({ ...current, [item.id]: value }))}
              onEndEditing={() => { void renamePreference(item); }}
              blurOnSubmit
              returnKeyType="done"
              style={styles.editInput}
            />
            <MotionPressable accessibilityRole="button" accessibilityLabel={`Move ${preferenceLabel(item)} left`} disabled={index === 0 || busy} onPress={() => movePreference(index, -1)} style={[styles.iconButton, index === 0 && styles.disabled]}>
              <UiIcon name="chevron-back" size={16} color={colors.textSecondary} />
            </MotionPressable>
            <MotionPressable accessibilityRole="button" accessibilityLabel={`Move ${preferenceLabel(item)} right`} disabled={index === confirmed.length - 1 || busy} onPress={() => movePreference(index, 1)} style={[styles.iconButton, index === confirmed.length - 1 && styles.disabled]}>
              <UiIcon name="chevron-forward" size={16} color={colors.textSecondary} />
            </MotionPressable>
            <MotionPressable accessibilityRole="button" accessibilityLabel={`Remove preference ${preferenceLabel(item)}`} disabled={busy} onPress={() => {
              void update(() => onForget(item.id), 'Could not remove this preference. Try again.');
            }} style={styles.iconButton}>
              <UiIcon name="close" size={17} color={colors.textSecondary} />
            </MotionPressable>
          </View>
        ) : (
          <View key={item.id} style={[styles.bubble, !layout.isDesktop && styles.bubbleMobile]}>
            <Text style={[styles.bubbleText, !layout.isDesktop && styles.bubbleTextMobile]}>{preferenceLabel(item)}</Text>
          </View>
        ))}
      </View>

      {!editing && pending.length ? (
        <View style={[styles.pendingWrap, !grouped && !memoryEnabled && styles.muted]}>
          {grouped && <Text accessibilityRole="header" style={styles.suggestionsTitle}>Suggested by Picki</Text>}
          {pending.map((item) => (
            <View key={item.id} style={[styles.pendingBubble, !layout.isDesktop && styles.pendingBubbleMobile]}>
              <Text style={[styles.pendingText, !layout.isDesktop && styles.pendingTextMobile]}>{preferenceLabel(item)}</Text>
              <View style={styles.pendingActions}>
                <MotionPressable accessibilityRole="button" disabled={busy} onPress={() => { void resolvePending(item.id, 'confirm'); }} style={styles.confirmAction}>
                  <Text style={styles.confirmActionText}>Confirm</Text>
                </MotionPressable>
                <MotionPressable accessibilityRole="button" disabled={busy} onPress={() => { void resolvePending(item.id, 'dismiss'); }} style={styles.dismissAction}>
                  <Text style={styles.dismissActionText}>Dismiss</Text>
                </MotionPressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {editing && (grouped || memoryEnabled) ? (
        <View style={styles.addRow}>
          <TextInput
            accessibilityLabel="Add preference"
            placeholder="Add preference"
            placeholderTextColor={colors.textSoft}
            value={newPreference}
            maxLength={100}
            onChangeText={setNewPreference}
            onSubmitEditing={() => { void addPreference(); }}
            returnKeyType="done"
            style={styles.addInput}
          />
          <MotionPressable accessibilityRole="button" accessibilityLabel="Add preference" disabled={busy || !newPreference.trim()}
            onPress={() => { void addPreference(); }} style={[styles.addButton, (busy || !newPreference.trim()) && styles.disabled]}>
            <UiIcon name="add" size={18} color={colors.brandContrast} />
            <Text style={styles.addButtonText}>Add</Text>
          </MotionPressable>
        </View>
      ) : null}
    </View>
  );
}

function createStyles(colors: DesignColors) {
  return StyleSheet.create({
    shell: { gap: 12 },
    shellCompact: { gap: 14, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.border, paddingLeft: 28 },
    shellMobile: { gap: 10, borderLeftWidth: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingLeft: 0, paddingTop: 14 },
    empty: { color: colors.textSecondary, fontSize: 14, lineHeight: 21 },
    error: { color: colors.danger, fontSize: 14, lineHeight: 21 },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
    title: { color: colors.textPrimary, fontSize: 25, fontWeight: '800', letterSpacing: -0.6 },
    titleMobile: { fontSize: 22, letterSpacing: -0.4 },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    editMode: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
    editModeText: { color: colors.brand, fontSize: 14, fontWeight: '700' },
    category: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radius.round, borderWidth: 1, borderColor: colors.border },
    categorySelected: { backgroundColor: colors.brandSoft, borderColor: colors.brandSoft },
    categoryLabel: { color: colors.textSecondary, fontWeight: '600', fontSize: 14 },
    categoryLabelSelected: { color: colors.brandInk },
    categoryTitle: { color: colors.textStrong, fontWeight: '700', fontSize: 18, marginTop: 4 },
    suggestionsTitle: { width: '100%', color: colors.textSecondary, fontSize: 14, fontWeight: '600' },
    bubbleWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    bubble: { borderRadius: radius.round, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceMuted, paddingHorizontal: 18, paddingVertical: 11 },
    bubbleMobile: { paddingHorizontal: 12, paddingVertical: 7 },
    bubbleText: { color: colors.textPrimary, fontSize: 16, lineHeight: 22, fontWeight: '600' },
    bubbleTextMobile: { fontSize: 14, lineHeight: 19 },
    pendingWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    pendingBubble: { maxWidth: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderRadius: radius.round, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceRaised, paddingLeft: 16, paddingRight: 7, paddingVertical: 7 },
    pendingBubbleMobile: { gap: 5, paddingLeft: 12, paddingVertical: 5 },
    pendingText: { color: colors.textPrimary, fontSize: 16, lineHeight: 22, fontWeight: '600' },
    pendingTextMobile: { fontSize: 14, lineHeight: 19 },
    pendingActions: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    confirmAction: { borderRadius: radius.round, backgroundColor: colors.brandSoft, paddingHorizontal: 10, paddingVertical: 6 },
    confirmActionText: { color: colors.brandInk, fontSize: 13, fontWeight: '700' },
    dismissAction: { borderRadius: radius.round, paddingHorizontal: 8, paddingVertical: 6 },
    dismissActionText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
    editBubble: { maxWidth: '100%', minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surfaceWarm, paddingLeft: 12, paddingRight: 5, paddingVertical: 4 },
    editInput: { flexGrow: 1, minWidth: 120, maxWidth: 210, color: colors.textPrimary, fontSize: 16, lineHeight: 22, fontWeight: '600', paddingVertical: 7, paddingRight: 4 },
    iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    addRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    addInput: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: radius.round, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceRaised, paddingHorizontal: 16, paddingVertical: 8, color: colors.textPrimary, fontSize: 16 },
    addButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: radius.round, backgroundColor: colors.brand, paddingHorizontal: 14 },
    addButtonText: { color: colors.brandContrast, fontSize: 15, fontWeight: '700' },
    muted: { opacity: 0.5 },
    disabled: { opacity: 0.3 },
  });
}
