import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View, type TextInputProps } from 'react-native';

import { MAX_ORDER_EMAIL_BYTES, type OrderImportConfirmInput, type OrderImportFields, type OrderImportPreview, type OrderImportResult } from '../lib/orderImport';
import { ownedProductAmount, ownedProductDate, ownedProductMinorAmount } from '../lib/ownedProducts';
import { useDesign, type DesignColors } from '../theme';
import { OwnedButton, OwnedDialog, OwnedField } from './OwnedProductEditor';

type OrderImportProps = {
  onPreview: (email: Blob) => Promise<OrderImportPreview>;
  onConfirm: (input: OrderImportConfirmInput) => Promise<OrderImportResult>;
  onImported: (result: OrderImportResult) => void;
  onClose: () => void;
};

const dateFields = [
  { key: 'purchased_on', label: 'Purchase date' },
  { key: 'return_by', label: 'Return deadline' },
  { key: 'warranty_until', label: 'Warranty expiration' },
] as const;

function reviewValues(fields: OrderImportFields) {
  return {
    name: fields.name ?? '',
    model: fields.model ?? '',
    merchant: fields.merchant ?? '',
    purchased_on: fields.purchased_on ?? '',
    return_by: fields.return_by ?? '',
    warranty_until: fields.warranty_until ?? '',
    price: fields.amount_minor !== null && fields.currency ? ownedProductAmount(fields.amount_minor, fields.currency) : '',
    currency: fields.currency ?? '',
  };
}

export function OrderImport({ onPreview, onConfirm, onImported, onClose }: OrderImportProps) {
  const { colors } = useDesign();
  const styles = useStyles();
  const fileInput = useRef<HTMLInputElement>(null);
  const [inputText, setInputText] = useState('');
  const [pasting, setPasting] = useState(Platform.OS !== 'web');
  const [preview, setPreview] = useState<OrderImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function inspect(email: Blob) {
    if (busy) return;
    setError('');
    if (email.size > MAX_ORDER_EMAIL_BYTES) {
      setError('Choose an order email up to 1 MB.');
      return;
    }
    setBusy(true);
    try {
      const result = await onPreview(email);
      setInputText('');
      setPreview(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not read this order email.');
    } finally {
      setBusy(false);
    }
  }

  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (!/\.(?:eml|txt)$/i.test(file.name)) {
      setError('Choose an .eml or .txt file.');
      return;
    }
    void inspect(file);
  }

  if (preview?.imported_product) {
    return (
      <OwnedDialog title="Order already imported" onClose={onClose}>
        <Text style={styles.help}>{preview.imported_product.name} is already in My Stuff.</Text>
        <View style={styles.actions}><OwnedButton label="Done" primary onPress={onClose} /></View>
      </OwnedDialog>
    );
  }
  if (preview) {
    return <OrderReview preview={preview} onConfirm={onConfirm} onImported={onImported} onClose={onClose} />;
  }

  return (
    <OwnedDialog title="Import an order email" busy={busy} onClose={onClose}>
      <Text style={styles.help}>Choose one order email to get suggested product details. PickMate keeps the details you confirm.</Text>
      {Platform.OS === 'web' ? (
        <View style={styles.options}>
          <input ref={fileInput} type="file" accept=".eml,.txt,message/rfc822,text/plain" hidden onChange={selectFile} />
          <OwnedButton label="Choose .eml or .txt file" icon="document-outline" primary disabled={busy}
            onPress={() => fileInput.current?.click()} />
          {!pasting ? <OwnedButton label="Paste email text" disabled={busy} onPress={() => setPasting(true)} /> : null}
        </View>
      ) : null}
      {pasting ? (
        <>
          <OwnedField label="Order email text" value={inputText} onChangeText={setInputText} editable={!busy}
            placeholder="Paste the order confirmation" multiline maxLength={MAX_ORDER_EMAIL_BYTES} />
          <View style={styles.options}>
            <OwnedButton label="Review pasted email" disabled={busy || !inputText.trim()} onPress={() => {
              void inspect(new Blob([inputText], { type: 'text/plain' }));
            }} />
          </View>
        </>
      ) : null}
      {busy ? <ActivityIndicator color={colors.brand} accessibilityLabel="Reading order email" /> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </OwnedDialog>
  );
}

function OrderReview({ preview, onConfirm, onImported, onClose }: {
  preview: OrderImportPreview;
} & Omit<OrderImportProps, 'onPreview'>) {
  const styles = useStyles();
  const [values, setValues] = useState(() => reviewValues(preview.fields));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function field(key: keyof typeof values, label: string, props: TextInputProps = {}) {
    return <OwnedField key={key} label={label} value={values[key]} editable={!saving} column
      onChangeText={(text) => setValues((current) => ({ ...current, [key]: text }))} {...props} />;
  }

  async function save() {
    if (saving) return;
    setError('');
    const name = values.name.trim();
    if (!name) return setError('Enter a product name.');
    for (const { key, label } of dateFields) {
      if (values[key].trim() && !ownedProductDate(values[key])) {
        return setError(`Enter a valid ${label.toLowerCase()} in YYYY-MM-DD format.`);
      }
    }
    const currency = values.currency.trim().toUpperCase();
    const price = values.price.trim();
    const amount = price ? ownedProductMinorAmount(price, currency) : null;
    if ((price && amount === null) || (!price && currency)) {
      return setError('Enter a valid purchase price and a three-letter currency code.');
    }
    setSaving(true);
    try {
      const result = await onConfirm({
        import_id: preview.import_id,
        product: {
          name,
          model: values.model.trim() || null,
          merchant: values.merchant.trim() || null,
          purchased_on: values.purchased_on.trim() || null,
          return_by: values.return_by.trim() || null,
          warranty_until: values.warranty_until.trim() || null,
          amount_minor: amount,
          currency: currency || null,
        },
      });
      onImported(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this product.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <OwnedDialog title="Review order details" busy={saving} onClose={onClose}>
      <Text style={styles.help}>Check the suggested details against your email and fill in any missing information you want to keep.</Text>
      <View style={styles.fieldGrid}>
        {field('name', 'Product name', { maxLength: 160 })}
        {field('model', 'Model', { maxLength: 160 })}
        {field('merchant', 'Store', { maxLength: 160 })}
        {field('price', 'Item price', { placeholder: '0.00', keyboardType: 'decimal-pad', maxLength: 18 })}
        {field('currency', 'Currency', { placeholder: 'USD', autoCapitalize: 'characters', autoCorrect: false, maxLength: 3 })}
        {dateFields.map(({ key, label }) => field(key, label, { placeholder: 'YYYY-MM-DD', maxLength: 10 }))}
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <OwnedButton label="Cancel" disabled={saving} onPress={onClose} />
        <OwnedButton label={saving ? 'Saving…' : 'Confirm and add product'} primary disabled={saving}
          onPress={() => { void save(); }} />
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
    help: { color: colors.textSecondary, fontSize: 15, lineHeight: 22 },
    options: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10 },
    fieldGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  });
}
