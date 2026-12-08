import { StyleSheet, Text, View } from 'react-native';
import { useDesign } from '../theme';
import { Icon } from './design/Icon';
import { Reveal } from './design/Motion';

export type PickiState = 'ready' | 'working' | 'monitoring' | 'attention' | 'completed';

const statusLabels: Record<PickiState, string> = {
  ready: 'Ready',
  working: 'Working',
  monitoring: 'Monitoring',
  attention: 'Needs attention',
  completed: 'Completed',
};
export function PickiAvatar({ tiny = false, hero = false, navigation = false }: { tiny?: boolean; hero?: boolean; navigation?: boolean }) {
  const { colors } = useDesign();
  const size = navigation ? 27 : hero ? 88 : tiny ? 25 : 42;
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      style={[styles.mark, { width: size, height: size, borderRadius: size / 2, backgroundColor: hero || navigation ? undefined : colors.brandSoft }]}
    >
      <Icon name='picki' size={size} />
    </View>
  );
}

export function PickiStatus({ state }: { state: PickiState }) {
  const { colors } = useDesign();
  const tone = state === 'completed' ? colors.success : state === 'attention' ? colors.warning
    : state === 'ready' ? colors.textSecondary : colors.brandInk;
  return (
    <Reveal playKey={state} style={styles.status}>
      <View style={[styles.dot, { backgroundColor: tone }]} />
      <Text accessibilityLiveRegion="polite" style={[styles.text, { color: tone }]}>{statusLabels[state]}</Text>
    </Reveal>
  );
}

const styles = StyleSheet.create({
  mark: { alignItems: 'center', justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  text: { fontSize: 11, lineHeight: 16, fontWeight: '700' },
});
