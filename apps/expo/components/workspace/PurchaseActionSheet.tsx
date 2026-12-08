import { Icon as UiIcon, type IconName } from '../design/Icon';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Text } from 'react-native';

import { useDesign } from '../../theme';
import { MotionPressable } from '../design/Motion';
import { OwnedDialog } from '../OwnedProductEditor';
import { BrowseSheet } from '../catalog/Browse';

export function PurchaseActionSheet({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: (dismiss: (afterDismiss?: () => void) => void) => ReactNode;
}) {
  const pendingAction = useRef<() => void>();
  const closing = useRef(false);
  const [visible, setVisible] = useState(true);
  const [height, setHeight] = useState(266);
  const native = Platform.OS !== 'web';

  const finish = useCallback(() => {
    if (!closing.current) return;
    closing.current = false;
    const action = pendingAction.current;
    pendingAction.current = undefined;
    onClose();
    action?.();
  }, [onClose]);

  const dismiss = useCallback((afterDismiss?: () => void) => {
    if (closing.current) return;
    closing.current = true;
    pendingAction.current = afterDismiss;
    setVisible(false);
  }, []);

  useEffect(() => {
    if (!visible && Platform.OS === 'android') finish();
  }, [finish, visible]);

  if (!native) return <OwnedDialog title={title} onClose={onClose}>
    {children((afterDismiss) => { onClose(); afterDismiss?.(); })}
  </OwnedDialog>;

  return <BrowseSheet title={title} visible={visible} onClose={() => dismiss()} onDismiss={finish} contentHeight={height}>
    <ScrollView keyboardShouldPersistTaps="handled" onContentSizeChange={(_, bodyHeight) => setHeight(Math.ceil(bodyHeight) + 72)}>
      {children(dismiss)}
    </ScrollView>
  </BrowseSheet>;
}

export function PurchaseActionRow({ label, icon, onPress, nested = false, danger = false, disabled = false, expanded }: {
  label: string;
  icon: IconName;
  onPress: () => void;
  nested?: boolean;
  danger?: boolean;
  disabled?: boolean;
  expanded?: boolean;
}) {
  const { colors } = useDesign();
  return <MotionPressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, expanded }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => [
      styles.row, nested && styles.nested, pressed && { backgroundColor: colors.surfaceMuted }, disabled && styles.disabled,
    ]}>
    <UiIcon name={icon} size={18} color={danger ? colors.danger : colors.brandInk} />
    <Text style={[styles.label, { color: danger ? colors.danger : colors.textStrong }]}>{label}</Text>
    {expanded != null && <UiIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSoft} />}
  </MotionPressable>;
}

const styles = StyleSheet.create({
  row: { minHeight: 48, paddingVertical: 6, paddingHorizontal: 5, flexDirection: 'row', alignItems: 'center', gap: 11 },
  nested: { paddingLeft: 22 },
  label: { flex: 1, fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.55 },
});
