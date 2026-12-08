import { Icon } from './design/Icon';
import type { ReactNode, Ref } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { PickiTool } from '../lib/pickiTools';
import { useDesign } from '../theme';
import { MotionPressable, Reveal } from './design/Motion';
import { PickiToolBar } from './PickiTools';

export function PickiComposer({
  inputRef, text, placeholder, focused, disabled, canSend, showSkills = true, references, referenceCount, pickerOpen, selected, onText,
  onFocus, onBlur, onPickReferences, onSend, onSelectSkill, onClearSkill, onMoreSkills,
}: {
  inputRef: Ref<TextInput>;
  text: string;
  placeholder: string;
  focused: boolean;
  disabled: boolean;
  canSend: boolean;
  showSkills?: boolean;
  references?: ReactNode;
  referenceCount: number;
  pickerOpen: boolean;
  selected?: PickiTool;
  onText: (text: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onPickReferences: () => void;
  onSend: () => void;
  onSelectSkill: (tool: PickiTool) => void;
  onClearSkill: () => void;
  onMoreSkills: () => void;
}) {
  const { colors } = useDesign();
  return <View style={[styles.shell, { backgroundColor: colors.surfaceMuted, borderColor: focused ? colors.borderStrong : colors.surfaceMuted }]}>
    {references && <Reveal style={styles.referenceStrip}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        accessibilityLabel={`Attached products, ${referenceCount}`} style={styles.referenceViewport} contentContainerStyle={styles.references}>
        {references}
      </ScrollView>
    </Reveal>}
    {selected && <Reveal playKey={selected.id} style={styles.selected}>
      <MotionPressable accessibilityRole="button" accessibilityLabel={`Remove ${selected.label} skill`}
        accessibilityState={{ disabled }} disabled={disabled} onPress={onClearSkill} style={styles.selectedHit}>
        <View style={[styles.tag, { backgroundColor: colors.brandSoft }]}>
          <Text style={[styles.tagText, { color: colors.brandInk }]}>{selected.short ?? selected.label}</Text>
          <Icon name="close" size={16} color={colors.brandInk} />
        </View>
      </MotionPressable>
    </Reveal>}
    <View style={styles.inputRow}>
      <MotionPressable accessibilityRole="button" accessibilityLabel={references ? 'Change product references' : 'Attach products'}
        accessibilityState={{ expanded: pickerOpen, disabled }} disabled={disabled} onPress={onPickReferences} style={styles.attachment}>
        <View style={[styles.attachIcon, (pickerOpen || referenceCount > 0) && { backgroundColor: colors.brandSoft }]}>
          <Icon name={pickerOpen ? "close" : "add"} size={20} color={pickerOpen || referenceCount ? colors.brandInk : colors.textPrimary} />
        </View>
      </MotionPressable>
      <TextInput testID="picki-message" ref={inputRef} value={text} onChangeText={onText} onFocus={onFocus} onBlur={onBlur} multiline
        accessibilityLabel="Message Picki" placeholder={placeholder} placeholderTextColor={colors.textSecondary}
        style={[styles.input, { color: colors.textStrong }]} />
      <MotionPressable testID="picki-send" accessibilityRole="button" accessibilityLabel="Send message" accessibilityState={{ disabled: !canSend }}
        disabled={!canSend} onPress={onSend} style={styles.sendHit}>
        <View style={[styles.send, { backgroundColor: canSend ? colors.brand : colors.surfaceMuted }]}>
          <Icon name="arrow-up" size={20} color={canSend ? colors.brandContrast : colors.textSoft} />
        </View>
      </MotionPressable>
    </View>
    {showSkills && <View style={styles.skillRow}>
      <PickiToolBar selected={selected?.id} disabled={disabled} onSelect={onSelectSkill} onMore={onMoreSkills} />
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  shell: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 22, paddingHorizontal: 7, paddingTop: 3, paddingBottom: 2 },
  inputRow: { minHeight: 48, flexDirection: 'row', alignItems: 'flex-end' },
  attachment: { width: 44, minHeight: 46, alignItems: 'center', justifyContent: 'center' },
  attachIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minWidth: 0, minHeight: 46, maxHeight: 120, fontSize: 16, lineHeight: 22, paddingVertical: 11, paddingHorizontal: 3 },
  sendHit: { width: 44, minHeight: 46, alignItems: 'center', justifyContent: 'center' },
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  referenceStrip: { gap: 3, paddingTop: 7 },
  referenceViewport: { height: 55, flexGrow: 0, flexShrink: 0 },
  references: { alignItems: 'center', gap: 7, paddingHorizontal: 5 },
  selected: { paddingHorizontal: 5 },
  selectedHit: { minHeight: 38, alignSelf: 'flex-start', justifyContent: 'center' },
  tag: { minHeight: 27, flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 14, paddingHorizontal: 8, paddingVertical: 3 },
  tagText: { fontSize: 13, lineHeight: 17, fontWeight: '700' },
  skillRow: { marginHorizontal: 2 },
});
