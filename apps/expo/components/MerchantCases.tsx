import { Icon as UiIcon } from './design/Icon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';

import {
  merchantCaseCurrencies, merchantCaseKinds, merchantCaseStatuses,
  type MerchantCase, type MerchantCaseApi, type MerchantCaseAssetRequest,
  type MerchantCaseDetail, type MerchantCaseEvent, type MerchantCaseInput, type MerchantCaseKind,
  type MerchantCasePreview, type MerchantCaseStatusInput,
} from '../lib/merchantCases';
import { ownedProductAmount, ownedProductLink, ownedProductMinorAmount, ownedProductMoney } from '../lib/ownedProducts';
import { useDesign, radius, type DesignColors } from '../theme';
import { OwnedButton, OwnedDialog, OwnedField } from './OwnedProductEditor';
import { dateTime, messageFor, useWorkspaceData } from './workspace/Workspace';

type Dialog =
  | { mode: 'create'; request?: MerchantCaseAssetRequest }
  | { mode: 'edit'; item: MerchantCaseDetail }
  | { mode: 'detail'; id: string };

const currentStatus = (item: MerchantCase) => item.status === 'draft' && item.authorization ? 'Authorized' : merchantCaseStatuses[item.status];

export function MerchantCases({ api, assetRequest, onAssetRequestHandled }: {
  api: MerchantCaseApi;
  assetRequest?: MerchantCaseAssetRequest | null;
  onAssetRequestHandled?: () => void;
}) {
  const { colors } = useDesign();
  const styles = useStyles();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const read = useCallback(() => api.listMerchantCases(), [api]);
  const { data, error, refresh } = useWorkspaceData(read);
  const handledAssetRequest = useRef<MerchantCaseAssetRequest | null>(null);

  useEffect(() => {
    if (assetRequest && handledAssetRequest.current !== assetRequest) {
      handledAssetRequest.current = assetRequest;
      setDialog({ mode: 'create', request: assetRequest });
      onAssetRequestHandled?.();
    }
  }, [assetRequest, onAssetRequestHandled]);

  const close = () => {
    if (dialog?.mode === 'edit') {
      setDialog({ mode: 'detail', id: dialog.item.id });
      return;
    }
    setDialog(null);
    void refresh();
  };

  async function save(scope: MerchantCaseInput) {
    const item = dialog?.mode === 'edit'
      ? await api.updateMerchantCase(dialog.item.id, { revision: dialog.item.revision, scope })
      : await api.createMerchantCase(scope);
    setDialog({ mode: 'detail', id: item.id });
    void refresh();
  }

  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Merchant cases</Text>
          <Text style={styles.secondary}>Prepare returns, warranty claims, price adjustments, and shopping quotes.</Text>
        </View>
        <OwnedButton label="New case" icon="add" onPress={() => setDialog({ mode: 'create' })} />
      </View>
      {error ? (
        <View style={styles.row}>
          <Text accessibilityRole="alert" style={[styles.error, styles.grow]}>{error}</Text>
          <OwnedButton label="Try again" onPress={() => { void refresh(); }} />
        </View>
      ) : data === null ? (
        <ActivityIndicator accessibilityLabel="Loading merchant cases" color={colors.brand} />
      ) : data.length ? data.map((item) => (
        <Pressable key={item.id} accessibilityRole="button" onPress={() => setDialog({ mode: 'detail', id: item.id })}
          style={({ pressed }) => [styles.caseRow, pressed && styles.pressed]}>
          <View style={styles.grow}>
            <Text style={styles.metadata}>{merchantCaseKinds[item.kind]} · {item.merchant}</Text>
            <Text style={styles.itemTitle}>{item.product_name}</Text>
            <Text style={styles.secondary}>{listStatus(item)}</Text>
          </View>
          <UiIcon name="chevron-forward" size={16} color={colors.textSecondary} />
        </Pressable>
      )) : <Text style={styles.secondary}>No merchant cases yet.</Text>}
      {dialog?.mode === 'create' || dialog?.mode === 'edit' ? (
        <CaseEditor key={dialog.mode === 'edit' ? dialog.item.id : dialog.request?.asset.id ?? 'new-case'}
          existing={dialog.mode === 'edit' ? dialog.item : undefined} request={dialog.mode === 'create' ? dialog.request : undefined}
          onSave={save} onClose={close} />
      ) : null}
      {dialog?.mode === 'detail' ? (
        <CaseDetailDialog key={dialog.id} api={api} id={dialog.id} onClose={close}
          onEdit={(item) => setDialog({ mode: 'edit', item })} onChange={() => { void refresh(); }} />
      ) : null}
    </View>
  );
}

function initialScope(existing?: MerchantCase, request?: MerchantCaseAssetRequest): MerchantCaseInput {
  if (existing) return {
    kind: existing.kind, product_name: existing.product_name, product_identifier: existing.product_identifier,
    merchant: existing.merchant, order_reference: existing.order_reference, details: existing.details,
    budget_minor: existing.budget_minor, currency: existing.currency, handoff_url: existing.handoff_url, asset_id: existing.asset_id,
  };
  return {
    kind: request?.kind ?? 'return_refund',
    merchant: request?.asset.merchant ?? '', product_name: request?.asset.name ?? '',
    product_identifier: request?.asset.model, details: request?.details,
    handoff_url: request?.asset.order_url, asset_id: request?.asset.id,
  };
}

function CaseEditor({ existing, request, onSave, onClose }: {
  existing?: MerchantCase;
  request?: MerchantCaseAssetRequest;
  onSave: (scope: MerchantCaseInput) => Promise<void>;
  onClose: () => void;
}) {
  const styles = useStyles();
  const [scope, setScope] = useState(() => initialScope(existing, request));
  const [currency, setCurrency] = useState(existing?.currency ?? 'USD');
  const [budget, setBudget] = useState(() => existing?.budget_minor && existing.currency
    ? ownedProductAmount(existing.budget_minor, existing.currency) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const isQuote = scope.kind === 'shopping_quote';

  function field(key: 'merchant' | 'product_name' | 'product_identifier' | 'order_reference' | 'details' | 'handoff_url',
    label: string, options: { multiline?: boolean; maxLength?: number; placeholder?: string } = {}) {
    return <OwnedField label={label} value={scope[key] ?? ''} editable={!busy} maxLength={options.maxLength ?? 160}
      placeholder={options.placeholder} multiline={options.multiline} autoCapitalize={key === 'handoff_url' ? 'none' : undefined}
      onChangeText={(value) => setScope((previous) => ({ ...previous, [key]: value }))} />;
  }

  async function save() {
    if (saving.current) return;
    setError('');
    const product_name = scope.product_name.trim();
    const merchant = scope.merchant.trim();
    const product_identifier = scope.product_identifier?.trim() || null;
    const handoff_url = scope.handoff_url?.trim() || null;
    const currencyCode = currency.trim().toUpperCase();
    const budgetMinor = isQuote ? ownedProductMinorAmount(budget, currencyCode) : null;
    if (!product_name || !merchant) return setError('Enter the product and merchant.');
    if (handoff_url && !ownedProductLink(handoff_url)) return setError('Enter a valid HTTPS merchant link.');
    if (isQuote && !product_identifier) return setError('Enter an exact model, SKU, or variant identifier.');
    if (isQuote && !merchantCaseCurrencies.some((code) => code === currencyCode)) return setError('Enter a supported currency code.');
    if (isQuote && !budgetMinor) return setError('Enter a positive maximum budget for the full purchase.');
    saving.current = true;
    setBusy(true);
    try {
      await onSave({
        kind: scope.kind, merchant, product_name, product_identifier, handoff_url,
        details: scope.details?.trim() || null,
        asset_id: isQuote ? null : scope.asset_id,
        order_reference: isQuote ? null : scope.order_reference?.trim() || null,
        budget_minor: budgetMinor, currency: isQuote ? currencyCode : null,
      });
    } catch (failure) {
      setError(messageFor(failure));
    } finally {
      setBusy(false);
      saving.current = false;
    }
  }

  return (
    <OwnedDialog title={existing ? 'Edit merchant case' : 'New merchant case'} busy={busy} onClose={onClose}>
      <View accessibilityRole="radiogroup" accessibilityLabel="Case type" style={styles.choices}>
        {(Object.entries(merchantCaseKinds) as [MerchantCaseKind, string][]).filter(([value]) => !scope.asset_id || value !== 'shopping_quote')
          .map(([value, label]) => (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: scope.kind === value, disabled: busy }}
              onPress={() => setScope((previous) => ({ ...previous, kind: value }))} disabled={busy}
              style={[styles.choice, scope.kind === value && styles.selectedChoice]}>
              <Text style={styles.choiceText}>{label}</Text>
            </Pressable>
          ))}
      </View>
      {field('product_name', 'Product')}
      {field('product_identifier', isQuote ? 'Exact model, SKU, or variant' : 'Model or SKU (optional)')}
      {field('merchant', 'Merchant')}
      {isQuote ? (
        <>
          <View style={styles.choices}>
            <OwnedField column label="Maximum total budget" value={budget} editable={!busy} maxLength={18}
              onChangeText={setBudget} keyboardType="decimal-pad" />
            <OwnedField column label="Currency code" value={currency} editable={!busy} maxLength={3}
              onChangeText={setCurrency} autoCapitalize="characters" />
          </View>
          <Text style={styles.secondary}>{merchantCaseCurrencies.join(', ')}</Text>
        </>
      ) : field('order_reference', 'Order reference (optional)')}
      {field('handoff_url', 'Merchant support link (optional)', { maxLength: 2000, placeholder: 'https://…' })}
      {field('details', 'Message details (optional)', { multiline: true, maxLength: 2000 })}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <View style={styles.choices}>
        <OwnedButton label="Cancel" disabled={busy} onPress={onClose} />
        <OwnedButton label={busy ? 'Saving…' : 'Save draft'} icon="save-outline" primary disabled={busy} onPress={() => { void save(); }} />
      </View>
    </OwnedDialog>
  );
}

const deliveryStatuses = {
  sending: 'Operator request in progress',
  accepted: 'Operator acknowledged receipt',
  rejected: 'Operator declined the request',
  unknown: 'Delivery could not be verified',
};
const deliveryExplanation = {
  sending: 'Refresh the case for the latest delivery status.',
  accepted: 'The operator acknowledged this request. Record the outcome after you hear from the merchant.',
  rejected: 'The operator declined this request. You can use the draft to contact the merchant yourself.',
  unknown: 'Check whether the operator received it before contacting the merchant yourself. PickMate keeps this attempt in the case history.',
};

function listStatus(item: MerchantCase) {
  if (item.status === 'draft' && item.dispatch) return deliveryStatuses[item.dispatch.status];
  return currentStatus(item);
}

function CaseDetailDialog({ api, id, onEdit, onClose, onChange }: {
  api: MerchantCaseApi;
  id: string;
  onEdit: (item: MerchantCaseDetail) => void;
  onClose: () => void;
  onChange: () => void;
}) {
  const { colors } = useDesign();
  const styles = useStyles();
  const [item, setItem] = useState<MerchantCaseDetail | null>(null);
  const [preview, setPreview] = useState<MerchantCasePreview | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState<MerchantCaseStatusInput['status'] | null>(null);
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const pending = useRef(false);
  const version = useRef(0);

  const reload = useCallback(async () => {
    const current = ++version.current;
    const [next, nextPreview] = await Promise.allSettled([api.merchantCase(id), api.previewMerchantCase(id)]);
    if (current !== version.current) return;
    if (next.status === 'fulfilled') setItem(next.value);
    if (nextPreview.status === 'fulfilled') setPreview(nextPreview.value);
    setError(next.status === 'rejected' ? messageFor(next.reason) : nextPreview.status === 'rejected' ? messageFor(nextPreview.reason) : '');
  }, [api, id]);

  useEffect(() => {
    void reload();
    return () => { version.current++; };
  }, [reload]);

  async function doUpdate(operation: () => Promise<MerchantCaseDetail>, clearRecord = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const value = await operation();
      setItem(value);
      if (clearRecord) {
        setRecording(false);
        setStatus(null);
        setReference('');
        setNote('');
      }
      onChange();
      await reload();
    } catch (failure) {
      setError(messageFor(failure));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function openMerchant(url: string) {
    const parsed = ownedProductLink(url);
    if (!parsed) return setError('This merchant link could not be opened.');
    void Linking.openURL(parsed.toString()).catch(() => setError('This merchant link could not be opened.'));
  }

  async function shareDraft(message: string) {
    try {
      if (Platform.OS === 'web') {
        await navigator.clipboard.writeText(message);
        setNotice('Draft copied.');
      } else {
        await Share.share({ message });
      }
    } catch {
      setError('Select the draft text to copy it.');
    }
  }

  const nextStatuses: MerchantCaseStatusInput['status'][] = item?.status === 'draft' ? ['contacted', 'closed']
    : item?.status === 'contacted' ? ['resolved', 'closed'] : item?.status === 'resolved' ? ['closed'] : [];
  const currentPreview = preview?.revision === item?.revision ? preview : null;
  const manualPreviewToken = currentPreview?.manual_preview_token;
  const handoffUrl = item?.handoff_url;
  const canAuthorize = item?.status === 'draft' && !item.dispatch && !item.authorization && (item.kind === 'shopping_quote' || currentPreview?.delivery === 'operator');
  const canEdit = item?.status === 'draft' && !item.dispatch && !item.authorization;
  const sending = item?.dispatch?.status === 'sending';
  const canSend = item?.status === 'draft' && !item.dispatch && item.authorization?.delivery === 'operator';
  const canHandoff = item?.status === 'draft' && (item.dispatch?.status === 'rejected' || (
    !item.dispatch && item.authorization?.delivery !== 'operator' && (item.kind !== 'shopping_quote' || !!item.authorization)
  ));

  return (
    <OwnedDialog title={item ? merchantCaseKinds[item.kind] : 'Merchant case'} busy={busy} onClose={onClose}>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={styles.secondary}>{notice}</Text> : null}
      {!item ? error ? <OwnedButton label="Try again" onPress={() => { void reload(); }} />
        : <ActivityIndicator accessibilityLabel="Loading case" color={colors.brand} /> : (
        <>
          <View style={styles.stack}>
            <Text accessibilityRole="header" style={styles.itemTitle}>{item.product_name}</Text>
            <Text style={styles.secondary}>{item.merchant} · {currentStatus(item)}</Text>
            {item.kind === 'shopping_quote' && item.budget_minor && item.currency ? (
              <Text style={styles.secondary}>Maximum total budget {ownedProductMoney(item.budget_minor, item.currency)}</Text>
            ) : null}
          </View>
          {preview ? (
            <View style={styles.preview}>
              <Text accessibilityRole="header" style={styles.itemTitle}>Message preview</Text>
              {currentPreview?.delivery === 'operator' && item.authorization?.delivery !== 'manual' ? (
                <Text style={styles.secondary}>Operator intake at {currentPreview.recipient}</Text>
              ) : null}
              {currentPreview?.delivery === 'manual' || item.authorization?.delivery === 'manual' ? (
                <Text style={styles.secondary}>Contact the merchant using the draft below.</Text>
              ) : null}
              <Text selectable style={styles.message}>{preview.message}</Text>
              {canHandoff && currentPreview ? (
                <View style={styles.choices}>
                  <OwnedButton label={Platform.OS === 'web' ? 'Copy draft' : 'Share draft'} disabled={busy}
                    onPress={() => { void shareDraft(currentPreview.message); }} />
                  {handoffUrl ? <OwnedButton label="Open merchant link" icon="open-outline" disabled={busy}
                    onPress={() => openMerchant(handoffUrl)} /> : null}
                </View>
              ) : null}
            </View>
          ) : null}
          {item.authorization && !item.dispatch ? (
            <Text style={styles.secondary}>
              {item.authorization.delivery === 'operator'
                ? `Authorized for ${item.authorization.recipient}. Review the draft before sending this request.`
                : 'Approved for manual handoff. Copy the draft and send it to the merchant yourself.'}
            </Text>
          ) : null}
          {item.dispatch ? (
            <View style={styles.preview}>
              <Text accessibilityRole="header" style={styles.itemTitle}>{deliveryStatuses[item.dispatch.status]}</Text>
              <Text style={styles.secondary}>{deliveryExplanation[item.dispatch.status]}</Text>
              {item.dispatch.reference ? <Text selectable style={styles.secondary}>Operator reference {item.dispatch.reference}</Text> : null}
              <Text selectable style={styles.secondary}>Request ID {item.dispatch.request_id}</Text>
            </View>
          ) : null}
          <View style={styles.choices}>
            {canEdit ? <OwnedButton label="Edit draft" disabled={busy} onPress={() => onEdit(item)} /> : null}
            {canAuthorize && currentPreview ? (
              <OwnedButton label={currentPreview.delivery === 'operator' ? 'Authorize operator request' : 'Approve manual quote'} primary disabled={busy}
                onPress={() => { void doUpdate(() => api.authorizeMerchantCase(id, {
                  revision: currentPreview.revision, preview_token: currentPreview.preview_token,
                })); }} />
            ) : null}
            {canAuthorize && currentPreview && manualPreviewToken ? (
              <OwnedButton label="Approve manual quote" disabled={busy}
                onPress={() => { void doUpdate(() => api.authorizeMerchantCase(id, {
                  revision: currentPreview.revision, preview_token: manualPreviewToken,
                })); }} />
            ) : null}
            {canSend ? <OwnedButton label="Send operator request" icon="send-outline" primary disabled={busy}
              onPress={() => { void doUpdate(() => api.dispatchMerchantCase(id, item.revision)); }} /> : null}
            {item.authorization && !sending ? <OwnedButton label="Revoke authorization" danger disabled={busy}
              onPress={() => { void doUpdate(() => api.revokeMerchantCase(id, item.revision)); }} /> : null}
            {nextStatuses.length && !recording && !sending ? (
              <OwnedButton label="Record update" disabled={busy} onPress={() => setRecording(true)} />
            ) : null}
            {sending || error ? <OwnedButton label="Refresh case" disabled={busy} onPress={() => { void reload(); }} /> : null}
          </View>
          {recording ? (
            <View style={styles.preview}>
              <Text accessibilityRole="header" style={styles.itemTitle}>Record what happened</Text>
              <View accessibilityRole="radiogroup" accessibilityLabel="Case status" style={styles.choices}>
                {nextStatuses.map((value) => (
                  <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: status === value, disabled: busy }}
                    style={[styles.choice, value === status && styles.selectedChoice]} disabled={busy} onPress={() => setStatus(value)}>
                    <Text style={styles.choiceText}>{merchantCaseStatuses[value]}</Text>
                  </Pressable>
                ))}
              </View>
              <OwnedField label="Merchant reference (optional)" value={reference} editable={!busy} onChangeText={setReference} maxLength={160} />
              <OwnedField label="Your notes (optional)" value={note} editable={!busy} onChangeText={setNote} maxLength={2000} multiline />
              <View style={styles.choices}>
                <OwnedButton label="Cancel update" disabled={busy} onPress={() => setRecording(false)} />
                <OwnedButton label="Save update" primary disabled={busy || !status || !nextStatuses.includes(status)} onPress={() => {
                  if (status) void doUpdate(() => api.recordMerchantCaseStatus(id, {
                    revision: item.revision, status, reference: reference.trim() || undefined, note: note.trim() || undefined,
                  }), true);
                }} />
              </View>
            </View>
          ) : null}
          <CaseHistory history={item.history} />
        </>
      )}
    </OwnedDialog>
  );
}

const eventLabels: Record<MerchantCaseEvent['action'], string> = {
  created: 'Draft created', edited: 'Draft edited', authorized: 'Scope authorized', revoked: 'Authorization revoked',
  recorded: 'Status recorded', dispatch_started: deliveryStatuses.sending, dispatch_finished: 'Delivery updated',
};

function CaseHistory({ history }: { history: MerchantCaseEvent[] }) {
  const styles = useStyles();
  return (
    <View style={styles.stack}>
      <Text accessibilityRole="header" style={styles.itemTitle}>History</Text>
      {[...history].reverse().map((event, index) => {
        const eventStatus = event.status;
        const title = event.action === 'recorded' && (eventStatus === 'contacted' || eventStatus === 'resolved' || eventStatus === 'closed')
          ? `${merchantCaseStatuses[eventStatus]} (reported by you)`
          : event.action === 'dispatch_finished' && (eventStatus === 'accepted' || eventStatus === 'rejected' || eventStatus === 'unknown')
            ? deliveryStatuses[eventStatus] : eventLabels[event.action];
        return (
          <View key={`${event.at}-${index}`} style={styles.historyRow}>
            <Text style={styles.choiceText}>{title}</Text>
            <Text style={styles.secondary}>{dateTime(event.at)}</Text>
            {event.reference ? <Text selectable style={styles.secondary}>Reference {event.reference}</Text> : null}
            {event.note ? <Text selectable style={styles.secondary}>{event.note}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}

function useStyles() {
  const { colors } = useDesign();
  return useMemo(() => createStyles(colors), [colors]);
}

function createStyles(colors: DesignColors) {
  return StyleSheet.create({
    section: { gap: 12 },
    row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 },
    grow: { flexGrow: 1, flexShrink: 1 },
    stack: { gap: 6 },
    sectionTitle: { fontSize: 24, lineHeight: 30, fontWeight: '700', color: colors.textStrong },
    itemTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700', color: colors.textStrong },
    secondary: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
    metadata: { color: colors.textSecondary, fontSize: 12, lineHeight: 18 },
    message: { color: colors.textStrong, fontSize: 15, lineHeight: 21 },
    error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 8 },
    choice: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 10 },
    selectedChoice: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
    choiceText: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: colors.textStrong },
    caseRow: {
      flexDirection: 'row', alignItems: 'center', gap: 15, paddingHorizontal: 14, paddingVertical: 12,
      borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, backgroundColor: colors.surface,
    },
    pressed: { backgroundColor: colors.surfaceMuted },
    preview: { gap: 10, padding: 13, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.surface },
    historyRow: { gap: 3, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 7, marginTop: 3 },
  });
}
