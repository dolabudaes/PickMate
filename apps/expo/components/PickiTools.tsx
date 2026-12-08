import { Icon, skillIcons, type IconName } from './design/Icon';
import { useEffect, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { LinearTransition, interpolateColor, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { composerShortcuts, visiblePickiTools, type PickiComposerTool, type PickiTool } from '../lib/pickiTools';
import { useDesign } from '../theme';
import { BrowseSheet } from './catalog/Browse';
import { MotionPressable, acknowledgeAction, motion } from './design/Motion';

export function PickiToolBar({ selected, disabled, onSelect, onMore }: {
  selected?: PickiComposerTool; disabled: boolean; onSelect: (tool: PickiTool) => void; onMore: () => void;
}) {
  const { colors } = useDesign();
  return <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
    style={styles.scrollToolbar} contentContainerStyle={styles.toolbar} accessibilityLabel="Skill shortcuts">
    {composerShortcuts.map((tool) => <ToolShortcut key={tool.id} tool={tool} active={selected === tool.id} disabled={disabled}
      onPress={() => onSelect(tool)} />)}
    <MotionPressable accessibilityRole="button" accessibilityLabel="More Skills" accessibilityState={{ disabled }} disabled={disabled}
      onPress={onMore} style={styles.hit}>
      <View style={styles.shortcut}>
        <Icon name="more" size={15} color={colors.textSecondary} disabled={disabled} />
        <Text style={[styles.shortcutLabel, { color: colors.textSecondary }]}>More</Text>
      </View>
    </MotionPressable>
  </ScrollView>;
}

function ToolShortcut({ tool, active, disabled, onPress }: {
  tool: PickiTool; active: boolean; disabled: boolean; onPress: () => void;
}) {
  const { colors, reduceMotion } = useDesign();
  const label = tool.short ?? tool.label;
  const progress = useSharedValue(active ? 1 : 0);
  useEffect(() => { progress.value = reduceMotion ? Number(active) : withTiming(Number(active), { duration: motion.micro }); }, [active, progress, reduceMotion]);
  const color = useAnimatedStyle(() => ({ color: interpolateColor(progress.value, [0, 1], [colors.textSecondary, colors.brandInk]) }));
  const indicator = useAnimatedStyle(() => ({ opacity: progress.value, transform: [{ scaleX: 0.65 + progress.value * 0.35 }] }));
  return <MotionPressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }}
    disabled={disabled} onPress={onPress} style={styles.hit}>
    <View style={styles.shortcut}>
      <Icon name={skillIcons[tool.id]} size={15} selected={active} disabled={disabled} color={active ? colors.brandInk : colors.textSecondary} />
      <Animated.Text numberOfLines={1} style={[styles.shortcutLabel, color]}>{label}</Animated.Text>
      <Animated.View style={[styles.indicator, { backgroundColor: colors.brand }, indicator]} />
    </View>
  </MotionPressable>;
}

const skillGroups: { title: string; ids: PickiComposerTool[] }[] = [
  { title: 'Find and compare', ids: ['deals', 'compare', 'smart', 'research'] },
  { title: 'Plan and follow up', ids: ['price', 'planner', 'reminders', 'care'] },
];

export function PickiToolsSheet({ open, selected, pinned, preferred, pinsReady, onTogglePin, onMovePin, onSelect, onClose }: {
  open: boolean; selected?: PickiComposerTool; onSelect: (tool: PickiTool) => void; onClose: () => void;
  pinned: readonly PickiComposerTool[]; pinsReady: boolean; onTogglePin: (id: PickiComposerTool) => void;
  preferred: readonly PickiTool[];
  onMovePin: (id: PickiComposerTool, offset: number) => void;
}) {
  const { colors } = useDesign();
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!open) setEditing(false); }, [open]);
  const visiblePins: PickiComposerTool[] = pinned.filter((id) => id !== 'memory');
  const skillList = [...new Map([...preferred, ...visiblePickiTools].map((tool) => [tool.id, tool])).values()];

  function choose(tool: PickiTool) {
    onClose();
    onSelect(tool);
  }

  const groups = [
    { title: 'Pinned', items: skillList.filter((tool) => visiblePins.includes(tool.id)) },
    ...skillGroups.map(({ title, ids }) => ({ title, items: skillList.filter((tool) => ids.includes(tool.id) && !visiblePins.includes(tool.id)) })),
  ];

  return <BrowseSheet title={editing ? 'Edit shortcuts' : 'More Skills'} compact visible={open} onClose={onClose}>
    {pinsReady && <MotionPressable accessibilityRole="button" onPress={() => { acknowledgeAction(); setEditing(!editing); }} style={styles.edit}>
      <Text style={[styles.shortcutText, { color: colors.brandInk }]}>{editing ? 'Done' : 'Edit shortcuts'}</Text>
    </MotionPressable>}
    <ScrollView key={editing ? 'edit' : 'skills'} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheet}>
      {editing ? skillList.map((tool) => {
        const index = visiblePins.indexOf(tool.id);
        const active = selected === tool.id;
        return <SkillRow key={tool.id} name={tool.label} position={editing ? index : -1} pinCount={visiblePins.length}
          onMove={(offset) => onMovePin(tool.id, offset)}>
          <View style={[styles.skillIcon, { backgroundColor: active ? colors.brandSoft : colors.surfaceMuted }]}>
            <Icon name={skillIcons[tool.id]} selected={active} size={20} color={active ? colors.brandInk : colors.textSecondary} />
          </View>
          <View style={styles.skillCopy}>
            <Text style={[styles.skillName, { color: active ? colors.brandInk : colors.textStrong }]}>{tool.label}</Text>
            {!editing && <Text style={[styles.description, { color: colors.textSecondary }]}>{tool.description}</Text>}
          </View>
          <PinControl icon={index >= 0 ? 'pin' : 'pin-outline'} label={`${index >= 0 ? 'Unpin' : 'Pin'} ${tool.label}`}
            selected={index >= 0} onPress={() => onTogglePin(tool.id)} />
        </SkillRow>;
      }) : groups.filter(({ items }) => items.length).map(({ title, items }) => <View key={title} style={styles.group}>
        <Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.textSecondary }]}>{title}</Text>
        <View style={styles.groupItems}>
          {items.map((tool) => {
            const active = tool.id === selected;
            return <MotionPressable key={tool.id} accessibilityRole="button" accessibilityLabel={tool.label}
              accessibilityState={{ selected: active }} onPress={() => choose(tool)}
              style={[styles.skillTile, { borderColor: colors.border }]}>
              <Icon name={skillIcons[tool.id]} selected={active} size={19} color={active ? colors.brandInk : colors.textSecondary} />
              <Text style={[styles.skillName, { color: active ? colors.brandInk : colors.textStrong }]}>{tool.label}</Text>
            </MotionPressable>;
          })}
        </View>
      </View>)}
    </ScrollView>
  </BrowseSheet>;
}

const skillRowHeight = 64;

function SkillRow({ name, position, pinCount, onMove, children }: {
  name: string; position: number; pinCount: number; onMove: (offset: number) => void; children: ReactNode;
}) {
  const { colors, reduceMotion } = useDesign();
  const translation = useSharedValue(0);
  const dragging = useSharedValue(false);
  const layer = useAnimatedStyle(() => ({ zIndex: dragging.value ? 1 : 0 }));
  const movement = useAnimatedStyle(() => ({ transform: [{ translateY: translation.value }] }));
  const drag = Gesture.Pan().activateAfterLongPress(160)
    .onStart(() => { dragging.value = true; runOnJS(acknowledgeAction)(); })
    .onUpdate(({ translationY }) => {
      translation.value = Math.max(-position * skillRowHeight, Math.min((pinCount - position - 1) * skillRowHeight, translationY));
    })
    .onEnd(() => {
      const offset = Math.round(translation.value / skillRowHeight);
      if (offset) runOnJS(onMove)(offset);
    })
    .onFinalize(() => {
      dragging.value = false;
      translation.value = reduceMotion ? 0 : withSpring(0, motion.spring);
    });
  return <Animated.View layout={reduceMotion ? undefined : LinearTransition.springify().damping(24).stiffness(270)} style={layer}>
    <Animated.View style={[styles.skill, { borderColor: colors.border, backgroundColor: colors.surfaceRaised }, movement]}>
    {children}
    {position >= 0 && <GestureDetector gesture={drag}>
      <View accessible accessibilityRole="adjustable" accessibilityLabel={`Reorder ${name}`}
        accessibilityHint="Hold and drag to move this pinned skill"
        accessibilityActions={[...(position > 0 ? [{ name: 'decrement', label: 'Move up' }] : []),
          ...(position < pinCount - 1 ? [{ name: 'increment', label: 'Move down' }] : [])]}
        onAccessibilityAction={(event) => onMove(event.nativeEvent.actionName === 'decrement' ? -1 : 1)} style={styles.pinControl}>
        <Icon name="reorder-two-outline" size={22} color={colors.textSecondary} />
      </View>
    </GestureDetector>}
    </Animated.View>
  </Animated.View>;
}

function PinControl({ icon, label, disabled = false, selected, onPress }: {
  icon: IconName; label: string; disabled?: boolean; selected?: boolean; onPress: () => void;
}) {
  const { colors } = useDesign();
  return <MotionPressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }} disabled={disabled}
    onPress={() => { acknowledgeAction(); onPress(); }} style={[styles.pinControl, disabled && styles.disabled]}>
    <Icon name={icon} size={17} color={selected ? colors.brandInk : colors.textSecondary} />
  </MotionPressable>;
}

const styles = StyleSheet.create({
  toolbar: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 3 },
  scrollToolbar: { maxHeight: 60, flexGrow: 0, flexShrink: 0 },
  hit: { minHeight: 45, minWidth: 59, flexGrow: 1, flexShrink: 0, justifyContent: 'center' },
  shortcut: { minHeight: 42, flexDirection: 'row', gap: 4, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center' },
  shortcutLabel: { textAlign: 'center', fontSize: 12, lineHeight: 15, fontWeight: '600', letterSpacing: -0.15 },
  indicator: { position: 'absolute', alignSelf: 'center', bottom: 4, width: 14, height: 2, borderRadius: 1 },
  shortcutText: { fontSize: 12, lineHeight: 16, fontWeight: '700' },
  edit: { minHeight: 44, alignSelf: 'flex-end', flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 7 },
  sheet: { paddingBottom: 14, paddingHorizontal: 4, width: '100%', maxWidth: 590, alignSelf: 'center' },
  group: { gap: 8, paddingBottom: 15 },
  groupTitle: { fontSize: 12, fontWeight: '700', lineHeight: 16 },
  groupItems: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  skillTile: { flexBasis: '48%', flexGrow: 1, minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 9,
    paddingHorizontal: 5, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  skill: { minHeight: skillRowHeight, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 9 },
  skillIcon: { width: 33, height: 33, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  skillCopy: { flex: 1, paddingVertical: 4, minWidth: 0 },
  skillName: { fontSize: 14, lineHeight: 19, fontWeight: '700' },
  description: { fontSize: 12, lineHeight: 16, marginTop: 2 },
  pinControl: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.35 },
});
