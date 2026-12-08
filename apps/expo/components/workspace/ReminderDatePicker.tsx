import { Icon as UiIcon } from '../design/Icon';
import { useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { useDesign } from '../../theme';
import { BrowseSheet } from '../catalog/Browse';
import { MotionPressable, acknowledgeAction } from '../design/Motion';

const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'full' });
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

export function ReminderDatePicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { colors } = useDesign();
  const [month, setMonth] = useState<Date>();
  const today = new Date();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : null;
  const selected = parsed && Number.isFinite(+parsed) && dayKey(parsed) === value ? parsed : null;
  const first = month ?? today;
  const start = new Date(first.getFullYear(), first.getMonth(), 1);
  const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  function move(offset: number) { setMonth(new Date(first.getFullYear(), first.getMonth() + offset, 1)); }

  return <>
    <MotionPressable accessibilityRole='button' accessibilityLabel={selected ? `Reminder date, ${dateFormat.format(selected)}` : 'Choose reminder date'}
      style={[styles.open, { backgroundColor: colors.surfaceMuted }]} onPress={() => { Keyboard.dismiss(); setMonth(selected ?? today); }}>
      <UiIcon name='calendar-clear-outline' size={19} color={colors.brandInk} />
      <Text style={[styles.summary, { color: colors.textStrong }]}>{selected ? dateFormat.format(selected) : 'Choose a date'}</Text>
      <UiIcon name='chevron-forward' size={15} color={colors.textSoft} />
    </MotionPressable>
    <BrowseSheet title='Reminder date' visible={Boolean(month)} onClose={() => setMonth(undefined)}>
      <View style={styles.calendar}>
        <View style={styles.monthControls}>
          <MonthButton direction='previous' onPress={() => move(-1)} />
          <Text accessibilityRole='header' style={[styles.month, { color: colors.textStrong }]}>{monthFormat.format(first)}</Text>
          <MonthButton direction='next' onPress={() => move(1)} />
        </View>
        <View style={styles.grid}>
          {days.map((name) => <Text key={name} style={[styles.cell, styles.weekday, { color: colors.textSecondary }]}>{name}</Text>)}
          {Array.from({ length: start.getDay() }, (_, index) => <View key={`empty-${index}`} style={styles.cell} />)}
          {Array.from({ length }, (_, index) => {
            const date = new Date(first.getFullYear(), first.getMonth(), index + 1, 12);
            const key = dayKey(date);
            const active = key === value;
            const past = key < dayKey(today);
            return <MotionPressable key={key} accessibilityRole='button' accessibilityLabel={dateFormat.format(date)}
              accessibilityState={{ selected: active, disabled: past }} disabled={past} style={styles.cell}
              onPress={() => { onChange(key); acknowledgeAction(); setMonth(undefined); }}>
              <View style={[styles.date, active && { backgroundColor: colors.brand }]}>
                <Text style={[styles.number, { color: active ? colors.brandContrast : past ? colors.textSoft : colors.textStrong }]}>{index + 1}</Text>
              </View>
            </MotionPressable>;
          })}
        </View>
      </View>
    </BrowseSheet>
  </>;
}

function MonthButton({ direction, onPress }: { direction: 'previous' | 'next'; onPress: () => void }) {
  const { colors } = useDesign();
  return <MotionPressable accessibilityRole='button' accessibilityLabel={direction === 'previous' ? 'Previous month' : 'Next month'}
    onPress={onPress} style={styles.arrow}>
    <UiIcon name={direction === 'previous' ? 'chevron-back' : 'chevron-forward'} size={20} color={colors.textStrong} />
  </MotionPressable>;
}

const styles = StyleSheet.create({
  open: { minHeight: 51, justifyContent: 'space-between', alignItems: 'center', borderRadius: 12, paddingHorizontal: 12, gap: 8, flexDirection: 'row' },
  summary: { flex: 1, fontSize: 15, fontWeight: '700' }, calendar: { gap: 6, paddingBottom: 8 },
  monthControls: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  arrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  month: { fontSize: 18, fontWeight: '800' }, grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: '14.285%', minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  weekday: { minHeight: 24, textAlign: 'center', fontSize: 11 },
  date: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  number: { fontSize: 16, fontVariant: ['tabular-nums'], fontWeight: '600' },
});
