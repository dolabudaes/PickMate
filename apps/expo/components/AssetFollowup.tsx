import { useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { OwnedButton, OwnedDialog, OwnedField } from './OwnedProductEditor';
import { useDesign, type DesignColors } from '../theme';
import type { AgentTaskInput } from '../lib/agentWorkspace';
import { ownedProductDate, ownedProductMoney, type OwnedProduct } from '../lib/ownedProducts';

export type AssetFollowupRequest = {
  asset: OwnedProduct;
  kind: 'price_adjustment' | 'replenishment';
  suggestedCadence?: number;
  suggestedDate?: string;
};

function firstDate(suggestion?: string) {
  if (!suggestion) return '';
  const estimated = ownedProductDate(suggestion, 9);
  if (estimated && estimated.getTime() > Date.now()) return suggestion;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const twoDigits = (value: number) => String(value).padStart(2, '0');
  return `${tomorrow.getFullYear()}-${twoDigits(tomorrow.getMonth() + 1)}-${twoDigits(tomorrow.getDate())}`;
}

export function AssetFollowup({ request, onSchedule, onClose }: {
  request: AssetFollowupRequest;
  onSchedule: (input: AgentTaskInput) => Promise<void>;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { asset, kind, suggestedCadence, suggestedDate } = request;
  const adjustment = kind === 'price_adjustment';
  const [date, setDate] = useState(() => firstDate(suggestedDate));
  const [cadence, setCadence] = useState(suggestedCadence ? String(suggestedCadence) : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const label = adjustment ? 'Watch for price adjustment' : 'Set restock reminder';
  const paid = asset.amount_minor != null && asset.currency ? ownedProductMoney(asset.amount_minor, asset.currency) : null;
  const eligibleToWatch = Boolean(paid && asset.amount_minor && (asset.catalog_product_id || asset.product_url));

  async function schedule() {
    if (inFlight.current) return;
    const due = date.trim() ? ownedProductDate(date, adjustment ? 23 : 9) : null;
    if (adjustment && due) due.setMinutes(59, 59, 999);
    if ((adjustment || date.trim()) && (!due || due.getTime() <= Date.now())) {
      setError('Enter a future date in YYYY-MM-DD format.');
      return;
    }
    const days = Number(cadence.trim());
    if (!adjustment && (!/^\d{1,3}$/.test(cadence.trim()) || days < 1 || days > 365)) {
      setError('Enter a reminder interval of 1 to 365 days.');
      return;
    }
    const dueAt = due?.toISOString();
    const base = { asset_id: asset.id, product_name: asset.name, ...(dueAt ? { due_at: dueAt } : {}) };
    const input: AgentTaskInput = adjustment ? {
      ...base, kind, title: `Check price adjustment for ${asset.name}`,
      idempotency_key: `${asset.id}:${kind}:${dueAt}`,
    } : {
      ...base, kind, title: `Restock ${asset.name}`, cadence_days: days,
      idempotency_key: `${asset.id}:${kind}:${days}:${dueAt ?? 'next'}`,
    };
    inFlight.current = true;
    setSaving(true);
    setError('');
    try {
      await onSchedule(input);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not schedule this task.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <OwnedDialog title={label} busy={saving} onClose={onClose}>
      <Text style={styles.name}>{asset.name}</Text>
      {adjustment ? (
        <>
          <Text style={styles.body}>{eligibleToWatch
            ? `Picki compares verified offers with the ${paid} you recorded. Check the merchant’s policy and enter its claim deadline.`
            : 'Edit this purchase to add its paid total and a catalog product or product link before tracking a price adjustment.'}</Text>
          {eligibleToWatch ? <OwnedField label="Merchant’s price adjustment deadline (YYYY-MM-DD)" value={date} onChangeText={setDate}
            autoCapitalize="none" placeholder="YYYY-MM-DD" editable={!saving} maxLength={10} /> : null}
        </>
      ) : (
        <>
          <OwnedField label="Remind every (days)" value={cadence} onChangeText={setCadence} keyboardType="number-pad"
            placeholder="30" editable={!saving} maxLength={3} />
          <OwnedField label="First reminder (YYYY-MM-DD, optional)" value={date} onChangeText={setDate}
            placeholder="YYYY-MM-DD" editable={!saving} maxLength={10} />
          <Text style={styles.body}>Leave the first date empty to be reminded one interval from today.</Text>
        </>
      )}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <OwnedButton label="Cancel" onPress={onClose} disabled={saving} />
        <OwnedButton label={saving ? 'Scheduling…' : label} primary disabled={saving || (adjustment && !eligibleToWatch)}
          onPress={() => { void schedule(); }} />
      </View>
    </OwnedDialog>
  );
}

function useStyles() {
  const { colors } = useDesign();
  return useMemo(() => createStyles(colors), [colors]);
}

function createStyles(colors: DesignColors) {
  return StyleSheet.create({
    name: { color: colors.textStrong, fontWeight: '700', fontSize: 16 },
    body: { color: colors.textSecondary, lineHeight: 20 },
    error: { color: colors.danger, lineHeight: 20 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  });
}
