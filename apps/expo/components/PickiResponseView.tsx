import { Icon } from './design/Icon';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { displayTitle } from '../lib/format';
import { humanizeText } from '../lib/presentation';
import { visibleSuggestedActions } from '../lib/recommendationPresentation';
import type { PickiProductRef, StructuredPickiResponse, SuggestedPickiAction } from '../lib/shoppingTurn';
import { radius, useDesign } from '../theme';
import type { Product } from '../types';
import { MotionPressable, useMotionLayout } from './design/Motion';
import { PickiComparisonGrid } from './PickiComparisonGrid';
import { PickiDecisionBrief } from './PickiDecisionBrief';
import { PickiProductCard } from './PickiProductCard';

export function pickiDisplayMessage(text: string, structured?: StructuredPickiResponse | null) {
  return humanizeText(structured?.primaryMessage?.trim() || text);
}

export function hasPickiStructuredExtras(structured?: StructuredPickiResponse | null) {
  return Boolean(structured && (
    structured.keyFacts?.length || structured.productRefs?.length || structured.detailSections?.length
    || structured.suggestedActions?.length || structured.clarificationOptions?.length
    || structured.comparisonData?.rows?.length || structured.comparisonData?.columns?.length
    || structured.decisionHighlight || structured.decisionBrief || structured.importantDrawbacks?.length
    || structured.evidenceNotes?.length
  ));
}

export function PickiResponseView({
  structured, getProduct, onQuickAction, onSendMessage, onOpenProduct, onSaveProduct, onAddProduct, onCompareProducts, onSaveComparison, onAskProduct, onTrackProduct,
  savedProductIds, cartProductIds, busy = false,
}: {
  structured: StructuredPickiResponse;
  getProduct: (id: string) => Product | undefined;
  onQuickAction: (action: 'cheaper' | 'compare' | 'why_this') => void;
  onSendMessage: (text: string) => void;
  onOpenProduct: (id: string) => void;
  onSaveProduct: (id: string) => void;
  onAddProduct: (id: string) => void;
  onCompareProducts: (ids: string[]) => Promise<void>;
  onSaveComparison?: (ids: string[]) => Promise<void>;
  onAskProduct: (id: string, title: string) => void;
  onTrackProduct: (id: string, title: string) => void;
  savedProductIds: string[];
  cartProductIds: string[];
  busy?: boolean;
}) {
  const { colors } = useDesign();
  const animateLayout = useMotionLayout();
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const [toCompare, setToCompare] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const comparisonPending = useRef(false);
  const [issue, setIssue] = useState('');
  const [savingComparison, setSavingComparison] = useState(false);
  const [comparisonSaved, setComparisonSaved] = useState(false);
  const savePending = useRef(false);
  const comparison = structured.comparisonData;
  const alreadySaved = comparisonSaved || Boolean(comparison?.savedComparisonId);
  const comparisonIds = [...new Set(comparison?.columns?.flatMap((column) => column.productId ? [column.productId] : []) ?? [])];
  const refs = shownRecommendations(structured.productRefs);
  const productCount = refs.filter((ref) => ref.productId).length;
  const reasons = structured.keyFacts?.slice(0, 2).map((fact) => fact.text).join(' ');
  const drawback = structured.importantDrawbacks?.[0];
  const clarification = visibleSuggestedActions(structured.clarificationOptions || []);
  const suggestions = clarification.length ? [] : visibleSuggestedActions(structured.suggestedActions || []);

  async function compare() {
    if (toCompare.length < 2 || comparisonPending.current) return;
    comparisonPending.current = true;
    setComparing(true);
    setIssue('');
    try {
      await onCompareProducts(toCompare);
    } catch {
      setIssue('The comparison could not load. Try again.');
    } finally {
      comparisonPending.current = false;
      setComparing(false);
    }
  }

  async function saveComparison() {
    if (!onSaveComparison || savePending.current || alreadySaved) return;
    savePending.current = true;
    setIssue('');
    setSavingComparison(true);
    try {
      await onSaveComparison(comparisonIds);
      setComparisonSaved(true);
    } catch {
      setIssue('The comparison could not be saved. Try again.');
    } finally {
      setSavingComparison(false);
      savePending.current = false;
    }
  }

  return (
    <View style={styles.wrap}>
      {structured.decisionHighlight && structured.decisionHighlight !== structured.primaryMessage ? (
        <Text style={[styles.highlight, { borderColor: colors.brand, color: colors.textStrong }]}>{structured.decisionHighlight}</Text>
      ) : null}
      {clarification.length ? (
        <View style={[styles.clarify, { backgroundColor: colors.surfaceMuted }]}>
          <Text style={[styles.label, { color: colors.textStrong }]}>Choose an option</Text>
          <View style={styles.actions}>
            {clarification.map((option) => (
              <FollowUp key={option.id || option.label} label={option.label} disabled={busy} onPress={() => onSendMessage(option.message)} />
            ))}
          </View>
        </View>
      ) : null}

      {comparison?.columns?.length ? <>
        <PickiComparisonGrid
          columns={comparison.columns}
          rows={comparison.rows}
          winner={comparison.winnerProductId}
          getProduct={getProduct}
          onOpen={onOpenProduct}
          onSave={onSaveProduct}
          savedProductIds={savedProductIds}
        />
        {onSaveComparison && !alreadySaved && comparisonIds.length >= 2 && comparisonIds.length <= 4 && <View style={styles.actions}>
          <FollowUp label={savingComparison ? 'Saving comparison…' : 'Save comparison'}
            disabled={savingComparison} onPress={() => void saveComparison()} />
        </View>}
      </> : refs.length ? (
        <View style={styles.products}>
          {refs.map((reference, index) => {
            const id = reference.productId;
            const product = id ? getProduct(id) : undefined;
            const title = product ? displayTitle(product) : reference.title || 'this product';
            const saved = Boolean(id && savedProductIds.includes(id));
            const selected = Boolean(id && toCompare.includes(id));
            const inCart = Boolean(id && cartProductIds.includes(id));
            return (
              <PickiProductCard
                key={id || `${reference.title}-${index}`}
                product={product}
                reference={reference}
                reason={index === 0 ? reasons : undefined}
                onOpen={id ? () => onOpenProduct(id) : undefined}
                actions={id ? [
                  { label: saved ? 'Saved' : 'Save', icon: saved ? 'bookmark' : 'bookmark-outline', selected: saved, onPress: () => onSaveProduct(id) },
                  { label: inCart ? 'View Cart' : 'Add to Cart', icon: 'bag-handle-outline', selected: inCart, onPress: () => onAddProduct(id) },
                  { label: 'Track price', icon: 'eye-outline', onPress: () => onTrackProduct(id, title) },
                  ...(productCount > 1 ? [{
                    label: selected ? 'Selected' : 'Compare',
                    icon: 'git-compare-outline' as const,
                    selected,
                    onPress: () => {
                      if (comparing) return;
                      if (!selected && toCompare.length === 4) {
                        setIssue('You can compare up to four products.');
                        return;
                      }
                      animateLayout();
                      setIssue('');
                      setToCompare((current) => selected ? current.filter((item) => item !== id) : [...current, id]);
                    },
                  }] : []),
                  { label: 'Ask Picki', icon: 'chatbubble-outline', onPress: () => onAskProduct(id, title) },
                ] : []}
              />
            );
          })}
          {toCompare.length ? (
            <View style={[styles.compareBar, { backgroundColor: colors.rail }]}>
              <Text style={[styles.label, { color: colors.textPrimary }]}>{toCompare.length === 1 ? 'Select one more product' : `${toCompare.length} selected`}</Text>
              {toCompare.length > 1 ? <FollowUp label={comparing ? 'Comparing…' : 'Compare selected'} disabled={comparing} onPress={() => { void compare(); }} /> : null}
            </View>
          ) : null}
        </View>
      ) : reasons ? <Text style={[styles.body, { color: colors.textPrimary }]}>{reasons}</Text> : null}
      {issue ? <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{issue}</Text> : null}
      {drawback ? (
        <View style={[styles.caution, { backgroundColor: colors.warningSoft }]}>
          <Icon name="alert-circle-outline" size={17} color={colors.warning} />
          <Text style={[styles.body, { flex: 1, color: colors.textPrimary }]}><Text style={styles.label}>Before you buy. </Text>{drawback}</Text>
        </View>
      ) : null}

      {structured.decisionBrief ? <PickiDecisionBrief structured={structured} onSendMessage={onSendMessage} busy={busy} getProductTitle={(id) => {
        const item = getProduct(id);
        return item ? displayTitle(item) : comparison?.columns?.find((column) => column.productId === id)?.title
          ?? refs.find((reference) => reference.productId === id)?.title;
      }} /> : null}
      {structured.detailSections?.map((section) => {
        if (!section.lines?.length) return null;
        const expanded = openSections[section.id] ?? (section.id !== 'speaker-sound' && !section.collapsed);
        return (
          <View key={section.id} style={[styles.details, { borderColor: colors.border }]}>
            <MotionPressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => {
                animateLayout();
                setOpenSections((current) => ({ ...current, [section.id]: !expanded }));
              }}
              style={styles.detailToggle}
            >
              <Text style={[styles.label, { flex: 1, color: colors.textStrong }]}>{section.title}</Text>
              <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSecondary} />
            </MotionPressable>
            {expanded ? section.lines.map((line, index) => <Text key={index} style={[styles.body, { color: colors.textSecondary }]}>{line}</Text>) : null}
          </View>
        );
      })}
      {structured.evidenceNotes?.slice(0, 2).map((note, index) => (
        <Text key={index} style={[styles.body, { color: colors.textSecondary }]}>{note}</Text>
      ))}
      {suggestions.length ? (
        <View style={styles.actions}>
          {suggestions.map((action) => (
            <FollowUp key={action.id} label={action.label} disabled={busy} onPress={() => runSuggestedAction(action, onQuickAction, onSendMessage)} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function FollowUp({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const { colors } = useDesign();
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.chip, { borderColor: colors.borderStrong, opacity: disabled ? 0.55 : 1 }]}
    >
      <Text style={[styles.label, { color: colors.textPrimary }]}>{label}</Text>
    </MotionPressable>
  );
}

function shownRecommendations(refs: PickiProductRef[] = []) {
  const chosen = refs.find((ref) => ref.role === 'primary');
  const unique = new Map<string, PickiProductRef>();
  for (const ref of chosen ? [chosen, ...refs] : refs) {
    const key = ref.productId || ref.title;
    if (key && !unique.has(key)) unique.set(key, ref);
  }
  return [...unique.values()].slice(0, 5);
}

function runSuggestedAction(action: SuggestedPickiAction, onQuickAction: (action: 'cheaper' | 'compare' | 'why_this') => void, onSendMessage: (text: string) => void) {
  if (action.href?.startsWith('/')) router.push(action.href as never);
  else if (action.kind === 'quick' && action.action) onQuickAction(action.action);
  else if (action.message?.trim()) onSendMessage(action.message.trim());
}

const styles = StyleSheet.create({
  wrap: { marginTop: 8, gap: 12, minWidth: 0 },
  products: { gap: 8 },
  highlight: { paddingLeft: 10, borderLeftWidth: 2, fontSize: 14, fontWeight: '600', lineHeight: 21 },
  clarify: { padding: 10, borderRadius: radius.lg, gap: 6 },
  compareBar: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', alignItems: 'center', padding: 8, borderRadius: radius.md },
  caution: { flexDirection: 'row', gap: 8, padding: 10, borderRadius: radius.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, borderRadius: radius.md },
  label: { fontSize: 13, fontWeight: '600', lineHeight: 19 },
  body: { fontSize: 13, lineHeight: 19 },
  details: { borderTopWidth: StyleSheet.hairlineWidth, gap: 5 },
  detailToggle: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
});
