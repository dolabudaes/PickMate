import { Icon as UiIcon } from './design/Icon';
import { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import type { StructuredPickiResponse } from '../lib/shoppingTurn';
import { useDesign } from '../theme';
import { MotionPressable, useMotionLayout } from './design/Motion';

export function PickiDecisionBrief({ structured, getProductTitle, onSendMessage, busy }: {
  structured: StructuredPickiResponse;
  getProductTitle: (id: string) => string | undefined;
  onSendMessage: (text: string) => void;
  busy: boolean;
}) {
  const { colors } = useDesign();
  const animateLayout = useMotionLayout();
  const [expanded, setExpanded] = useState(false);
  const [linkError, setLinkError] = useState(false);
  const brief = structured.decisionBrief;
  if (!brief) return null;
  const quotes = (brief.review?.quotes ?? []).filter((quote) => quote.snippet);
  const evidence = (brief.evidence ?? []).filter((item) => item.claim && item.availability === 'verified'
    && (item.evidenceType !== 'customer_review' || !quotes.some((quote) => quote.productId === item.productId)));
  const findings = brief.angles?.filter((item) => item.body && item.body !== structured.primaryMessage) ?? [];
  const hasDetails = Boolean(evidence.length || quotes.length || findings.length || brief.gap || brief.changeCondition || brief.switches?.length);
  if (!hasDetails) return null;
  return (
    <View style={styles.root}>
        <View style={[styles.row, { borderColor: colors.border }]}>
          <MotionPressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => { animateLayout(); setExpanded(!expanded); }} style={styles.switch}>
            <UiIcon name="document-text-outline" size={17} color={colors.brandInk} />
            <Text style={[styles.label, { flex: 1, color: colors.textStrong }]}>Sources and reviews</Text>
            <UiIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSecondary} />
          </MotionPressable>
          {expanded ? (
            <View style={styles.details}>
              {findings.slice(0, 3).map((angle) => <View key={angle.id || angle.title}>
                <Text style={[styles.label, { color: colors.textStrong }]}>{angle.title}</Text>
                <Text style={[styles.body, { color: colors.textSecondary }]}>{angle.body}</Text>
              </View>)}
              {quotes.map((quote, index) => <View key={`${quote.productId}:${index}`} style={[styles.quote, { backgroundColor: colors.surfaceMuted }]}>
                <Text style={[styles.label, { color: colors.textStrong }]} numberOfLines={1}>
                  {quote.productId ? getProductTitle(quote.productId) ?? 'Customer review' : 'Customer review'}
                </Text>
                <Text style={[styles.body, { color: colors.textSecondary }]}>“{quote.snippet}”</Text>
              </View>)}
              {evidence.slice(0, 12).map((item, index) => {
                const source = item.source;
                const isLink = Boolean(source && /^https:\/\//i.test(source));
                const title = item.productId ? getProductTitle(item.productId) : undefined;
                return (
                  <View key={`${item.productId}:${index}`}>
                    {title && <Text numberOfLines={1} style={[styles.label, { color: colors.textStrong }]}>{title}</Text>}
                    <Text style={[styles.body, { color: colors.textPrimary }]}>{item.claim}</Text>
                    {isLink && source ? (
                      <MotionPressable accessibilityRole="link" style={styles.switch} onPress={() => {
                        setLinkError(false);
                        void Linking.openURL(source).catch(() => setLinkError(true));
                      }}>
                        <Text style={[styles.label, { color: colors.brandInk }]}>Open source</Text>
                        <UiIcon name="open-outline" color={colors.brandInk} size={13} />
                      </MotionPressable>
                    ) : null}
                  </View>
                );
              })}
              {brief.gap ? <Text style={[styles.body, { color: colors.textSecondary }]}>{brief.gap}</Text> : null}
              {brief.changeCondition ? <Text style={[styles.body, { color: colors.textSecondary }]}>{brief.changeCondition}</Text> : null}
              {!!brief.switches?.length && <View style={styles.switches}>
                {brief.switches.slice(0, 2).map((item) => <MotionPressable key={item.id} accessibilityRole="button" disabled={busy}
                  onPress={() => onSendMessage(item.message)} style={styles.switch}>
                  <UiIcon name="arrow-forward-outline" color={colors.brandInk} size={14} />
                  <Text style={[styles.label, { color: colors.brandInk }]}>{item.label}</Text>
                </MotionPressable>)}
              </View>}
              {linkError ? <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>The source link could not open.</Text> : null}
            </View>
          ) : null}
        </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 6 },
  row: { gap: 4, borderTopWidth: StyleSheet.hairlineWidth },
  details: { gap: 11, paddingBottom: 7 },
  quote: { gap: 4, paddingHorizontal: 9, paddingVertical: 8, borderRadius: 10 },
  body: { fontSize: 13, lineHeight: 19 },
  label: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  switches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  switch: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44 },
});
