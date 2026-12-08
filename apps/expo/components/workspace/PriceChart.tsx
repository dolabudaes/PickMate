import { Icon as UiIcon } from '../design/Icon';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Animated, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { agentMoney } from '../../lib/agentWorkspace';
import { chartPriceWindow, type PriceSeries } from '../../lib/observedTrend';
import { useDesign } from '../../theme';
import { motion, MotionPressable, Reveal } from '../design/Motion';

const ranges = [
  { label: '7D', accessibilityLabel: 'Last 7 days', days: 7 },
  { label: '30D', accessibilityLabel: 'Last 30 days', days: 30 },
  { label: '90D', accessibilityLabel: 'Last 90 days', days: 90 },
  { label: 'All', accessibilityLabel: 'All available observations', days: 0 },
] as const;

type Range = (typeof ranges)[number];
type Point = PriceSeries['points'][number];
const inset = 9;
const dateLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const observationDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export function PriceChart({ series, currency, sourceLink, compact = false, target, simulated = false, inlineReadout = false, feature = false }: {
  series: PriceSeries[];
  currency: string;
  sourceLink?: (url: string) => ReactNode;
  compact?: boolean;
  target?: number | null;
  simulated?: boolean;
  inlineReadout?: boolean;
  feature?: boolean;
}) {
  const { colors } = useDesign();
  const [selected, setSelected] = useState('');
  const [range, setRange] = useState<Range>(ranges[3]);
  const listing = series.find((item) => item.id === selected) ?? series[0];
  if (!listing) return <Text style={[styles.caption, { color: colors.textSecondary }]}>
    {feature ? 'No price history yet.' : simulated ? 'Awaiting the first simulated quote.' : 'Awaiting the first verified total.'}
  </Text>;
  return (
    <View style={styles.chart}>
      {series.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps='handled'
          accessibilityLabel='Price history listings' style={styles.listingViewport} contentContainerStyle={styles.listingOptions}>
          {series.map((item) => (
            <MotionPressable
              key={item.id}
              accessibilityRole='button'
              accessibilityLabel={item.label}
              accessibilityState={{ selected: item.id === listing.id }}
              onPress={() => setSelected(item.id)}
              style={[
                styles.option, styles.listingOption,
                { backgroundColor: item.id === listing.id ? colors.brandSoft : colors.surfaceMuted },
              ]}
            >
              <Text numberOfLines={1} style={[styles.rangeText, { color: item.id === listing.id ? colors.brandInk : colors.textSecondary }]}>
                {item.shortLabel ?? item.label}
              </Text>
            </MotionPressable>
          ))}
        </ScrollView>
      ) : !feature && <Text style={[styles.caption, { color: colors.textSecondary }]}>{listing.label}</Text>}
      {!compact && <View style={[styles.selectors, feature ? styles.featureRail : styles.rangeRail, feature
        ? { borderColor: colors.chartGrid } : { backgroundColor: colors.surfaceMuted }]} accessibilityLabel='Price history range'>
        {ranges.map((option) => (
          <MotionPressable
            accessibilityRole='button'
            accessibilityLabel={option.accessibilityLabel}
            accessibilityState={{ selected: option === range }}
            key={option.label}
            onPress={() => setRange(option)}
            style={[styles.option, styles.range, feature && styles.featureRange, option === range && (feature
              ? { borderBottomColor: colors.brand, backgroundColor: colors.brandSoft }
              : { backgroundColor: colors.surfaceRaised })]}
          >
            <Text style={[styles.rangeText, { color: option === range ? (feature ? colors.brandInk : colors.textStrong) : colors.textSecondary }]}>{option.label}</Text>
          </MotionPressable>
        ))}
      </View>}
      <Reveal phase='component' playKey={`${listing.id}:${range.label}`}>
        <ObservationPlot key={`${listing.id}:${range.label}`} points={listing.points} range={range} currency={currency}
          target={target} simulated={simulated || Boolean(listing.simulated)} inlineReadout={inlineReadout} feature={feature} />
      </Reveal>
      {listing.source && !simulated && !listing.simulated ? sourceLink?.(listing.source) : null}
    </View>
  );
}

function ObservationPlot({ points, range, currency, target, simulated, inlineReadout, feature }: {
  points: Point[]; range: Range; currency: string; target?: number | null; simulated: boolean; inlineReadout: boolean; feature: boolean;
}) {
  const { colors } = useDesign();
  const plotHeight = feature ? 136 : 134;
  const plotMidline = plotHeight / 2;
  const gridLines = [inset, plotMidline, plotHeight - inset];
  const [width, setWidth] = useState(0);
  const [focused, setFocused] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const { rangeStart, rangeEnd, visible, min, max } = useMemo(
    () => chartPriceWindow(points, range.days, target), [points, range.days, target],
  );
  const coordinates = useMemo(() => visible.map((item) => ({
    x: rangeStart === rangeEnd ? width / 2 : inset + (item.time - rangeStart) / (rangeEnd - rangeStart) * Math.max(0, width - inset * 2),
    y: min === max ? plotMidline : inset + (max - item.amount) / (max - min) * (plotHeight - inset * 2),
  })), [max, min, plotHeight, plotMidline, rangeEnd, rangeStart, visible, width]);
  const inspectPosition = useCallback((x: number) => {
    if (!coordinates.length) return;
    const nearest = coordinates.reduce((best, candidate, position) => (
      Math.abs(candidate.x - x) < Math.abs(coordinates[best].x - x) ? position : best
    ), 0);
    setPicked(visible[nearest].time);
  }, [coordinates, visible]);
  const gesture = useMemo(() => Gesture.Simultaneous(
    Gesture.Tap().runOnJS(true).onEnd((event, success) => { if (success) inspectPosition(event.x); }),
    Gesture.Pan().activeOffsetX([-7, 7]).failOffsetY([-10, 10]).runOnJS(true).onUpdate((event) => inspectPosition(event.x)),
  ), [inspectPosition]);
  if (!visible.length) {
    return (
      <View style={[styles.empty, { minHeight: plotHeight, backgroundColor: colors.surfaceMuted }]}>
        <UiIcon name='stats-chart-outline' size={20} color={colors.textSecondary} />
        <Text style={[styles.caption, { color: colors.textSecondary }]}>{feature ? 'No prices in this range.' : simulated ? 'No simulated totals in this range.' : 'No verified totals in this range.'}</Text>
      </View>
    );
  }
  const first = visible[0];
  const last = visible[visible.length - 1];
  const pickedIndex = visible.findIndex((point) => point.time === picked);
  const index = pickedIndex >= 0 ? pickedIndex : visible.length - 1;
  const point = visible[index];
  const delta = last.amount - first.amount;
  const pointColor = feature && target != null && last.amount <= target ? colors.success : colors.brand;
  const date = observationDate.format(point.time);
  const recordedTotal = `${agentMoney(point.amount, currency)} on ${date}`;
  const active = coordinates[index];
  const targetY = target == null ? undefined : min === max ? plotMidline : inset + (max - target) / (max - min) * (plotHeight - inset * 2);

  function inspectIndex(next: number) {
    setPicked(visible[Math.max(0, Math.min(visible.length - 1, next))].time);
  }
  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
    if (event.key === 'Escape') {
      setPicked(null);
      return;
    }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : index + offsets[event.key];
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    setFocused(true);
    inspectIndex(next);
  }
  const plot = (
    <View style={[styles.plot, { height: plotHeight }]} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={StyleSheet.absoluteFill} pointerEvents='none' accessible={false}>
        {gridLines.map((y) => <View key={y} style={[styles.grid, { top: y, backgroundColor: colors.chartGrid }]} />)}
        {targetY != null && width > 0 && <TargetLine y={targetY} width={width} />}
        {width > 0 && coordinates.map(({ x, y }, position) => {
          const previous = coordinates[position - 1];
          if (!previous) return null;
          const dx = x - previous.x;
          const dy = y - previous.y;
          const length = Math.hypot(dx, dy);
          return (
            <View
              key={`line-${visible[position].time}`}
              style={[
                styles.segment, feature && styles.featureSegment,
                {
                  width: length, left: (previous.x + x - length) / 2, top: (previous.y + y - (feature ? 3 : 2)) / 2,
                  backgroundColor: pointColor, transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
                },
              ]}
            />
          );
        })}
        {width > 0 && (!feature || coordinates.length === 1) && coordinates.map(({ x, y }, position) => (
          <View
            key={visible[position].time}
            style={[styles.point, { left: x - 2.5, top: y - 2.5, backgroundColor: pointColor }]}
          />
        ))}
        {width > 0 && (
          <>
            <View style={[styles.guide, { left: active.x, backgroundColor: colors.borderStrong }]} />
            <View style={[styles.cursor, { left: active.x - 6, top: active.y - 6, borderColor: pointColor, backgroundColor: colors.surface }]} />
          </>
        )}
      </View>
      {Platform.OS === 'web' && (
        <div
          role={visible.length > 1 ? 'slider' : 'img'}
          tabIndex={visible.length > 1 ? 0 : undefined}
          aria-label={visible.length > 1 ? 'Price history observations' : recordedTotal}
          aria-valuemin={visible.length > 1 ? 1 : undefined}
          aria-valuemax={visible.length > 1 ? visible.length : undefined}
          aria-valuenow={visible.length > 1 ? index + 1 : undefined}
          aria-valuetext={visible.length > 1 ? recordedTotal : undefined}
          onKeyDown={handleKey}
          onFocus={(event) => setFocused(event.currentTarget.matches(':focus-visible'))}
          onBlur={() => setFocused(false)}
          onPointerDown={(event) => {
            if (!event.isPrimary) return;
            setFocused(false);
            event.currentTarget.setPointerCapture(event.pointerId);
            inspectPosition(event.clientX - event.currentTarget.getBoundingClientRect().left);
          }}
          onPointerMove={(event) => {
            if (!event.isPrimary || (event.pointerType !== 'mouse' && !event.currentTarget.hasPointerCapture(event.pointerId))) return;
            inspectPosition(event.clientX - event.currentTarget.getBoundingClientRect().left);
          }}
          style={{
            position: 'absolute', inset: 0, outline: focused ? `2px solid ${colors.focus}` : 'none',
            outlineOffset: 2, borderRadius: 4, touchAction: 'pan-y', cursor: visible.length > 1 ? 'crosshair' : 'default',
          }}
        />
      )}
    </View>
  );
  return (
    <View style={styles.chart}>
      {!feature && (inlineReadout ? <Text style={[styles.caption, { color: colors.textSecondary }]} accessibilityLiveRegion='polite'>
        {recordedTotal}
      </Text> : <View style={styles.readout}>
        <View style={styles.priceGroup}>
          <Text style={[styles.caption, { color: colors.textSecondary }]}>{simulated
            ? (pickedIndex < 0 ? 'Latest simulated total' : 'Simulated total')
            : (pickedIndex < 0 ? 'Latest verified total' : 'Verified total')}</Text>
          <Text style={[styles.price, { color: colors.textStrong }]}>{agentMoney(point.amount, currency)}</Text>
          <Text style={[styles.caption, { color: colors.textSecondary }]}>{date}</Text>
        </View>
        {visible.length > 1 && delta !== 0 && (
          <View style={[styles.delta, { backgroundColor: delta < 0 ? colors.successSoft : colors.surfaceMuted }]}>
            <UiIcon name={delta < 0 ? 'arrow-down-outline' : 'arrow-up-outline'} size={14} color={delta < 0 ? colors.success : colors.textSecondary} />
            <Text style={[styles.rangeText, { color: delta < 0 ? colors.success : colors.textSecondary }]}
              accessibilityLabel={`${delta < 0 ? 'Down' : 'Up'} ${agentMoney(Math.abs(delta), currency)} over range`}>
              {agentMoney(Math.abs(delta), currency)} over range
            </Text>
          </View>
        )}
      </View>)}
      <View style={styles.axes}>
        <View style={styles.horizontalAxis}>
          {Platform.OS === 'web' ? plot : (
            <GestureDetector gesture={gesture}>
              <View
                collapsable={false}
                accessible
                accessibilityRole={visible.length > 1 ? 'adjustable' : 'image'}
                accessibilityLabel='Price history observations'
                accessibilityValue={{ text: recordedTotal }}
                accessibilityActions={visible.length > 1 ? [{ name: 'increment' }, { name: 'decrement' }] : []}
                onAccessibilityAction={(event) => inspectIndex(index + (event.nativeEvent.actionName === 'increment' ? 1 : -1))}
              >
                {plot}
              </View>
            </GestureDetector>
          )}
          <View style={styles.dates}>
            <Text style={[styles.caption, { color: colors.textSecondary }]}>{dateLabel.format(rangeStart)}</Text>
            {rangeEnd !== rangeStart && (
              <Text style={[styles.caption, { color: colors.textSecondary }]}>{dateLabel.format(rangeEnd)}</Text>
            )}
          </View>
        </View>
        <View style={[styles.verticalAxis, { height: plotHeight }, feature && styles.featureAxis, min === max && styles.centerAxis]}>
          <Text numberOfLines={feature ? 1 : undefined} adjustsFontSizeToFit={feature} minimumFontScale={0.75}
            style={[styles.caption, { color: colors.textSecondary }]}>{agentMoney(max, currency)}</Text>
          {min !== max && <Text numberOfLines={feature ? 1 : undefined} adjustsFontSizeToFit={feature} minimumFontScale={0.75}
            style={[styles.caption, { color: colors.textSecondary }]}>{agentMoney(min, currency)}</Text>}
          {feature && targetY != null && targetY >= 24 && targetY <= plotHeight - 24 && <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
            style={[styles.caption, styles.targetTick, { color: colors.brandInk, top: targetY - 9 }]}>{agentMoney(target, currency)}</Text>}
        </View>
      </View>
      {feature && pickedIndex >= 0 && <Text style={[styles.caption, { color: colors.textSecondary }]} accessibilityLiveRegion='polite'>
        {recordedTotal}
      </Text>}
      {feature && target != null && <View style={styles.targetKey}>
        <View style={[styles.keyDash, { backgroundColor: colors.brandInk }]} />
        <Text style={[styles.caption, { color: colors.textSecondary }]}>
          Target {agentMoney(target, currency)}
        </Text>
      </View>}
      {!feature && visible.length === 1 && (
        <Text style={[styles.caption, { color: colors.textSecondary }]}>
          {simulated ? 'One simulated total in this range.' : 'One verified total in this range.'}
        </Text>
      )}
    </View>
  );
}

function TargetLine({ y, width }: { y: number; width: number }) {
  const { colors, reduceMotion } = useDesign();
  const position = useRef(new Animated.Value(y)).current;
  useEffect(() => {
    if (reduceMotion) { position.setValue(y); return; }
    const animation = Animated.timing(position, { toValue: y, duration: motion.component, easing: motion.easing, useNativeDriver: Platform.OS !== 'web' });
    animation.start();
    return () => animation.stop();
  }, [position, reduceMotion, y]);
  return <Animated.View pointerEvents='none' style={[styles.targetLine, { transform: [{ translateY: position }] }]}>
    {Array.from({ length: Math.ceil(Math.max(0, width - inset * 2) / 9) }, (_, index) => (
      <View key={index} style={[styles.dash, { backgroundColor: colors.brandInk }]} />
    ))}
  </Animated.View>;
}

const styles = StyleSheet.create({
  chart: { gap: 12 },
  selectors: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  listingViewport: { height: 44, flexGrow: 0, flexShrink: 0 },
  listingOptions: { gap: 5, alignItems: 'center' },
  listingOption: { maxWidth: 154, alignItems: 'center', borderRadius: 11 },
  rangeRail: { borderRadius: 12, padding: 3 },
  featureRail: { borderBottomWidth: StyleSheet.hairlineWidth, gap: 2 },
  featureRange: { borderRadius: 6, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  targetKey: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  keyDash: { width: 14, height: 2, borderRadius: 1 },
  targetLine: { position: 'absolute', top: 0, left: inset, right: inset, flexDirection: 'row', gap: 4, overflow: 'hidden' },
  dash: { width: 5, height: 1.5, borderRadius: 1, flexShrink: 0 },
  targetTick: { position: 'absolute', left: 0, right: 0, fontWeight: '700', fontVariant: ['tabular-nums'] },
  option: { minHeight: 44, paddingVertical: 8, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 8 },
  range: { flex: 1, alignItems: 'center' },
  rangeText: { fontSize: 12, lineHeight: 17, fontWeight: '600' },
  caption: { fontSize: 12, lineHeight: 18 },
  readout: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  priceGroup: { gap: 2 },
  price: { fontSize: 31, lineHeight: 37, letterSpacing: -1.1, fontWeight: '600', fontVariant: ['tabular-nums'] },
  delta: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 20, paddingVertical: 5, paddingHorizontal: 8 },
  axes: { flexDirection: 'row', gap: 8 },
  horizontalAxis: { flex: 1, minWidth: 0, gap: 5 },
  verticalAxis: { justifyContent: 'space-between', paddingRight: 1 },
  featureAxis: { minWidth: 58 },
  centerAxis: { justifyContent: 'center' },
  plot: { position: 'relative' },
  grid: { position: 'absolute', left: 0, right: 0, height: 1 },
  segment: { position: 'absolute', height: 2, borderRadius: 1 },
  featureSegment: { height: 3, borderRadius: 1.5 },
  point: { position: 'absolute', width: 5, height: 5, borderRadius: 3 },
  cursor: { position: 'absolute', width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  guide: { position: 'absolute', top: 0, bottom: 0, width: 1 },
  dates: { flexDirection: 'row', justifyContent: 'space-between' },
  empty: { alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 12 },
});
